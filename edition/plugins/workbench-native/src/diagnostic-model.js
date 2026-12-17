import {createSnapshotStore} from '@deepseek-ai/dsh-client-store'

export function diagnosticModel(remote, fileActions) {
  const state=createSnapshotStore({phase:'idle',path:''})
  let generation=0,disposed=false,running=false
  return {
    state,
    async save() {
      if(disposed || running)return
      running=true
      const current=generation
      state.update(draft=>{draft.phase='busy';draft.path=''})
      try {
        const response=await remote.exportDiagnostics()
        if(disposed || generation!==current)return
        if(!response.ok)throw Error('Diagnostic export failed')
        const {archive,filename}=response.value
        const bytes=Uint8Array.from(atob(archive),char=>char.charCodeAt(0))
        if(!/^TokenWorks-diagnostics-[\w-]+\.zip$/u.test(filename) || bytes.length<4 || bytes[0]!==0x50 || bytes[1]!==0x4b || bytes[2]!==3 || bytes[3]!==4)
          throw Error('Invalid diagnostic archive')
        const blob=new Blob([bytes],{type:'application/zip'})
        const result=await fileActions.save({url:filename,name:filename,mediaType:blob.type,read:async()=>blob},fileActions.canSaveAs?'saveAs':'download')
        if(!disposed && generation===current)state.update(draft=>{draft.phase=result.status;draft.path=result.status==='saved'?result.path:''})
      } catch {
        if(!disposed && generation===current)state.update(draft=>{draft.phase='failed'})
      } finally {if(generation===current)running=false}
    },
    reset(){generation++;running=false;state.update(draft=>{draft.phase='idle';draft.path=''})},
    dispose(){disposed=true;generation++},
  }
}
