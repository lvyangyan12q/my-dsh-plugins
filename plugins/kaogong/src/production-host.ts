import type {Context} from '@deepseek-ai/cordis'
import {StudyWorkspace} from './study-workspace.ts'
import {StudySources,StudySourceRevoked} from './study-sources.ts'
import {StudyRoles} from './study-roles.ts'
import {mountStudyHttp} from './study-http.ts'
import {StudyTeaching} from './study-teaching.ts'
import {StudyTaskSessions} from './task-sessions.ts'
import type {ClassroomTaskDirectory} from './task-sessions.ts'
import {CurrentStudyHandoff} from './current-study-handoff.ts'
import {registerTaskOwners} from './task-owners.ts'
import {defineDomain,domainTable} from '@deepseek-ai/dsh-storage-domain'
import {z} from 'zod'
import {Mineru} from './mineru.ts'
import {businessRegistry} from './business-registry.ts'
import type {Config} from './business.ts'
import {KaogongInstancePool} from './instance-state.ts'
import type {KaogongInstanceState} from './instance-state.ts'
import {KaogongHost} from './instance-host.ts'
import {instanceView,overlay,readonlyRows,registerResources,sourceRows,type Rows} from './host-resources.ts'
import {roleSubjects,subjectRoleIds} from './role-definitions.ts'
import {PracticeRounds,PracticeError} from './practice-rounds.ts'
import {prepareBankPracticeDisplay} from './bank-practice-display.ts'
import {fingerprint} from './legacy-adoption-plan.ts'
import {Lessons} from './lessons.ts'
import type {BankQuestionRecord,KnowledgeEntryRecord} from './domain.ts'
import {adoptionDomain,adoptionPlansDomain,assertAdoptionReady,privateKnowledgeKey} from './legacy-adoption-state.ts'
import {legacyAssetRoutes,legacyAssetPaths} from './legacy-asset-http.ts'
import {materialImportDomain,materialPlansDomain,assertMaterialImportReady} from './materials-state.ts'
import {createMaterialImportOwner} from './materials-owner.ts'
import {mountMaterialImportHttp} from './materials-http.ts'
import type {ProvenAssetPlan} from './adopted-assets.ts'

const metadata=defineDomain({name:'kaogong_platform_rc3',version:1,tables:{
 receipts:domainTable(z.object({instanceId:z.string(),businessId:z.string(),kind:z.enum(['review','lesson']),requestId:z.string(),status:z.enum(['claimed','done','releasing','rejected'])})),
 jobs:domainTable(z.object({instanceId:z.string(),id:z.string()})),
}})
/** Public SDK registration only; legacy stores are not opened or adopted on activation. */
export async function mountKaogong(ctx:Context,config:Config){
 const disposers:(()=>void|Promise<void>)[]=[]
 let host:KaogongHost|undefined
 let materialImport:ReturnType<typeof createMaterialImportOwner>|undefined
 try{
  const workspace=await StudyWorkspace.open(ctx.storageDomain)
  disposers.push(()=>workspace.close())
  const sources=new StudySources(workspace),roles=new StudyRoles(ctx,workspace,config.roleCwd)
  disposers.push(await roles.install())
  // The task/classroom directory reads the same leased instance state as every
  // business command; it never guesses a task from the current global Session.
  const classroomTasks:ClassroomTaskDirectory={
   task:(instanceId,taskId)=>{
    if(!host)return Promise.reject(Error('考公宿主尚未就绪'))
    return host.state(instanceId,async state=>{
     const task=state.plan.read().tasks.find(row=>row.id===taskId)
     if(!task||task.kind!=='learn'||task.status!=='in-progress'||!task.lessonId)return null
     const lesson=state.lessonRecords.get(task.lessonId)
     if(!lesson||lesson.instanceId!==instanceId||lesson.request.taskId!==task.id)return null
     const roleId=subjectRoleIds[roleSubjects.indexOf(lesson.request.subject)]??'teacher'
     return {taskId:task.id,lessonId:task.lessonId,subject:lesson.request.subject,roleId}
    })
   },
   lesson:(instanceId,lessonId)=>{
    if(!host)return Promise.reject(Error('考公宿主尚未就绪'))
    return host.state(instanceId,async state=>{
     const lesson=state.lessonRecords.get(lessonId)
     if(!lesson||lesson.instanceId!==instanceId||!lesson.request.taskId)return null
     const roleId=subjectRoleIds[roleSubjects.indexOf(lesson.request.subject)]??'teacher'
     return {taskId:lesson.request.taskId,lessonId,subject:lesson.request.subject,roleId}
    })
   },
  }
  const classrooms=new StudyTaskSessions(workspace,roles,classroomTasks)
  const teaching=new StudyTeaching(ctx,workspace,roles,sources,classrooms)
  disposers.push(()=>teaching.close())
  const handoff=new CurrentStudyHandoff(ctx,workspace,config.currentSourceProfile)
  disposers.push(()=>handoff.close())
  disposers.push(mountStudyHttp(ctx,workspace,sources,roles,teaching,handoff,classrooms))
  const meta=await ctx.storageDomain.open(metadata)
  disposers.push(()=>meta.close())
  const adoptionState=await ctx.storageDomain.open(adoptionDomain)
  disposers.push(()=>adoptionState.close())
  const adoptionPlans=await ctx.storageDomain.open(adoptionPlansDomain)
  disposers.push(()=>adoptionPlans.close())
  const materialState=await ctx.storageDomain.open(materialImportDomain)
  disposers.push(()=>materialState.close())
  const materialPlans=await ctx.storageDomain.open(materialPlansDomain)
  disposers.push(()=>materialPlans.close())
  // Old receipts are only read for quarantine and exact original asset references, never resumed on activation.
  const assetPlans=():ProvenAssetPlan[]=>[
   ...[...adoptionState.table('journals').entries()].filter(([,row])=>row.status==='applied').flatMap(([,row])=>{const stored=adoptionPlans.table('plans').get(row.planId);return stored&&stored.fingerprint===row.planFingerprint?[stored.plan]:[]}),
   ...[...materialState.table('journals').entries()].filter(([,row])=>row.status==='applied').flatMap(([,row])=>{const stored=materialPlans.table('plans').get(row.planId);return stored&&stored.fingerprint===row.planFingerprint?[stored.plan]:[]}),
  ]
  const readBinding=async(instanceId:string,key:{subject:string})=>{
   const roleId=subjectRoleIds[roleSubjects.indexOf(key.subject)]??'teacher'
   return (await roles.read(instanceId,roleId)).binding
  }
  const pool=new KaogongInstancePool(ctx.storageDomain,{readBinding})
  const mineru=new Mineru(()=>config.mineru.get()??{})
  const registry=async(state:KaogongInstanceState,command='')=>{
   const viewId=await instanceView(workspace,state.instanceId)
   const {instance}=await workspace.resolveView(viewId)
   const legacyAsset=legacyAssetPaths.includes(command.replace(/^exact:/,'') as typeof legacyAssetPaths[number])
   const combined=command==='exact:/api/kaogong/dashboard'||command==='exact:/api/kaogong/lesson/create'
   const practiceCommand=command==='exact:/api/kaogong/errors'||command==='kaogong_practice'||command==='kaogong_practice_read'||command==='kaogong_practice_submit'||command.startsWith('exact:/api/kaogong/practice/')||command==='exact:/api/kaogong/plan/start'
   const needsBank=!legacyAsset&&(combined||practiceCommand||command.startsWith('kaogong_bank_'))
   const needsMaterials=!legacyAsset&&(combined||['exact:/api/kaogong/material-points','exact:/api/kaogong/recall','exact:/api/kaogong/plan/start','exact:/api/kaogong/route','exact:/api/kaogong/knowledge','exact:/api/kaogong/document-image','kaogong_knowledge_read','kaogong_knowledge_search','kaogong_knowledge_list'].includes(command))
   const unavailableSources:string[]=[]
   const dashboard=command==='exact:/api/kaogong/dashboard'
   const retainedRound=['exact:/api/kaogong/practice/read','exact:/api/kaogong/practice/submit','exact:/api/kaogong/practice/reflection','kaogong_practice_read','kaogong_practice_submit'].includes(command)
   const readSource=async<T extends Rows<BankQuestionRecord>|Rows<KnowledgeEntryRecord>>(resourceId:string,allowRevoked:boolean)=>{
    try{return await sources.call<T>({viewId,resourceId,action:'read'})}
    catch(error){if(!(error instanceof StudySourceRevoked)||!allowRevoked)throw error;unavailableSources.push(resourceId);return null}
   }
   const historicalOnly=command==='exact:/api/kaogong/errors'||command==='exact:/api/kaogong/practice/history'
   const bankSource=needsBank&&!historicalOnly?await readSource<Rows<BankQuestionRecord>>('question-bank',dashboard||retainedRound):null
   const bankRows=bankSource?.value.rows??[]
   const materialSource=needsMaterials?(await readSource<Rows<KnowledgeEntryRecord>>('materials',dashboard||command==='exact:/api/kaogong/material-points'||command==='exact:/api/kaogong/route'||command==='exact:/api/kaogong/recall'))?.value:null
   const materialRows=materialSource?.rows??[]
   const withMaterialMappingLease=<T,>(operation:()=>Promise<T>)=>sources.withGrantLease(async()=>{
    let fresh
    try{fresh=await sources.call<Rows<KnowledgeEntryRecord>>({viewId,resourceId:'materials',action:'read'})}
    catch(error){if(error instanceof StudySourceRevoked&&unavailableSources.includes('materials')&&!materialSource)return operation();throw error}
    if(fingerprint(fresh.value)!==fingerprint(materialSource))throw Error('资料授权或内容已变化，请重新预览')
    return operation()
   })
   const materialOwners=new Map(materialRows.filter(([id])=>!state.knowledgeEntries.get(id)).map(([id])=>[id,materialSource!.ownerInstanceId!]))
   const bankQuestions=instance.appId==='kaogong-library'?readonlyRows(bankRows):overlay(state.bankQuestions,bankRows)
   // The library's own view can inspect private lectures; sharing still passes through registerResources.
   const knowledgeEntries=instance.appId==='kaogong-library'?readonlyRows([...state.knowledgeEntries.entries()].filter(([,row])=>row.kind!=='笔记')):overlay(state.knowledgeEntries,materialRows)
   const display=practiceCommand&&bankSource?await prepareBankPracticeDisplay({instanceId:state.instanceId,ownBank:state.bankQuestions,rows:bankQuestions.entries(),externalOwner:bankSource.value.ownerInstanceId,plans:assetPlans(),revalidate:async()=>{const fresh=await sources.call<Rows<BankQuestionRecord>>({viewId,resourceId:'question-bank',action:'read'});if(fingerprint(fresh.connection)!==fingerprint(bankSource.connection)||fingerprint(fresh.value)!==fingerprint(bankSource.value))throw Error('题库授权或来源已变化，请重新打开练习。')}}):undefined
   const practice=new PracticeRounds(state.rounds,bankQuestions,state.questions,display?.materialStem,display?.materialOptions,unavailableSources.includes('question-bank')?id=>{if(!state.rounds.get(id)?.score)throw new PracticeError('资料授权已撤销，未提交轮次不可继续读取或提交',403)}:undefined)
   const lessons=new Lessons(state.lessonRecords,knowledgeEntries,practice,key=>readBinding(state.instanceId,key),state.lessonSelection)
   const scopedMineru={root:()=>mineru.root(),
    start:async(...args:Parameters<Mineru['start']>)=>{const job=await mineru.start(...args);await meta.table('jobs').put(job.id,{instanceId:state.instanceId,id:job.id});return job},
    collect:async(id:string)=>{if(meta.table('jobs').get(id)?.instanceId!==state.instanceId)throw Error('Document job does not belong to this instance');return mineru.collect(id)},
    image:async(id:string,asset:string)=>{const owner=meta.table('jobs').get(id)?.instanceId;if(owner!==state.instanceId&&(!owner||materialSource?.ownerInstanceId!==owner||!materialRows.some(([key])=>key==='mineru_'+id)))throw Error('Document source is not authorized');return mineru.image(id,asset)},
   }
   // Legacy absolute image roots remain unread until an explicit migration establishes ownership.
   const registry=businessRegistry({...config,questionImageRoot:{get:()=>undefined}},{...state,withMaterialMappingLease,materialOwners,unavailableSources,bankQuestions,knowledgeEntries,practice,lessons},scopedMineru)
      for(const route of legacyAssetRoutes({instanceId:state.instanceId,viewId,state,resources:sources,plans:assetPlans,newImage:async(id,reference)=>{
    const record=state.knowledgeEntries.get(id);if(!record||![...record.content.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].some(row=>row[1]===reference))return undefined
    const url=new URL(reference,'http://localhost'),job=url.searchParams.get('id'),asset=url.searchParams.get('asset')
    if(url.pathname!=='/api/kaogong/document-image'||!job||!asset||meta.table('jobs').get(job)?.instanceId!==state.instanceId)return undefined
    return scopedMineru.image(job,asset)
   }}))registry.routes.set(route.kind+':'+route.path,route)
   const addKnowledge=registry.tools.get('kaogong_knowledge_add')
   if(addKnowledge)registry.tools.set('kaogong_knowledge_add',{...addKnowledge,execute:async(args,execution)=>{
    const id=args&&typeof args==='object'&&'id'in args&&typeof args.id==='string'?args.id.trim():''
    // Generated IDs and known own edits have no source dependency. An explicit new ID must not shadow a shared record.
    if(id&&!state.knowledgeEntries.get(id)){
     const rows=await sourceRows<KnowledgeEntryRecord>(sources,viewId,'materials')
     if(rows.some(([key])=>key===id))throw Error('Shared source is read-only')
    }
    return addKnowledge.execute(args,execution)
   }})
   return {...registry,dispose:async()=>{await lessons.close();await practice.close()}}
  }
  host=new KaogongHost({applications:workspace,roles:roles,pool,connection:ctx.connection,registry,assertReady:instanceId=>{assertAdoptionReady(adoptionState.table('journals'),instanceId);assertMaterialImportReady(materialState.table('journals'),instanceId)}})
  const runtime=host
  disposers.push(()=>runtime.close())
  disposers.push(registerResources(runtime,workspace,sources,(instanceId,id)=>!!adoptionState.table('private_knowledge').get(privateKnowledgeKey(instanceId,id))||!!materialState.table('private_knowledge').get(privateKnowledgeKey(instanceId,id))))
  materialImport=createMaterialImportOwner(ctx,runtime,materialState,materialPlans,config,instanceId=>{assertAdoptionReady(adoptionState.table('journals'),instanceId);for(const[,journal]of adoptionState.table('journals').entries()){if(!['applying','unknown','applied'].includes(journal.status))continue;const prior=adoptionPlans.table('plans').get(journal.planId);if(journal.targetIntents?.includes(instanceId)||prior?.plan.targets.library.instanceId===instanceId)throw Object.assign(Error('MATERIAL_TARGET_HAS_LEGACY_SOURCE_INTENT'),{code:'MATERIAL_TARGET_HAS_LEGACY_SOURCE_INTENT'})}},workspace)
  disposers.push(()=>materialImport!.close())
  disposers.push(mountMaterialImportHttp(ctx,materialImport))
  disposers.push(registerTaskOwners(runtime,teaching,meta.table('receipts'),sources))
  // Registration descriptors do not read tables or create a Session.
  const templates=businessRegistry(config,{} as KaogongInstanceState,mineru)
  for(const [key,route] of templates.routes)disposers.push(ctx.webServer.register({...route,handler:(req,res)=>runtime.http(key,req,res)}))
  for(const path of legacyAssetPaths)disposers.push(ctx.webServer.register({kind:'exact',path,handler:(req,res)=>runtime.http('exact:'+path,req,res)}))
  const toolEntries=[...templates.tools.entries()].map(([name,tool])=>({name,definition:{...tool,execute:(args:unknown,execution:unknown)=>runtime.tool(name,args,execution)}}))
  const toolsService=ctx.tools as unknown as {
   include?(registry:{get(name:string,scope?:{id?:string}):unknown;getAll(scope?:{id?:string}):unknown[]}):()=>void
   register(definition:unknown,options?:{when(context:{agent:{session:{id:string}}}):Promise<boolean>}):()=>void
  }
  // DSH 0.3 uses the calling Agent as the synchronous lookup scope and removed register's old when option.
  // Execution still re-runs the full async resolveSession/assertNative check inside runtime.tool().
  if(toolsService.include){
   const visible=(scope?:{id?:string})=>scope?.id?toolEntries.filter(entry=>runtime.activeSync(entry.name,scope.id!)):[]
   disposers.push(toolsService.include({get:(name,scope)=>visible(scope).find(entry=>entry.name===name)?.definition,getAll:scope=>visible(scope).map(entry=>entry.definition)}))
  }else{
   for(const entry of toolEntries)disposers.push(toolsService.register(entry.definition,{when:context=>runtime.active(entry.name,context)}))
  }
 }catch(error){
  // Stop admission before withdrawing sources and releasing metadata.
  await materialImport?.close();await host?.close()
  await Promise.allSettled(disposers.reverse().map(remove=>Promise.resolve().then(remove)))
  throw error
 }
 return async()=>{
  await materialImport?.close();await host?.close()
  for(const remove of disposers.reverse())await remove()
 }
}
