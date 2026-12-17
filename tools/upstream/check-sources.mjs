// Check maintained-file coverage and modification declarations independently of the build receipt.
import {readFileSync,existsSync,realpathSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {sourceFileSet} from './audit-eduwork-distribution.mjs'

export function checkSources(registry,files){
  const actual=new Map(files.map(file=>[file.path,file.sha256]))
  const rows=[...registry.files,...registry.communityPackages.flatMap(pkg=>pkg.files)]
  const covered=new Set(),errors=[]
  for(const row of rows){
    covered.add(row.path)
    if(!actual.has(row.path))errors.push(`${row.path}: registered file is missing`)
    else if(actual.get(row.path)!==row.upstreamSHA256&&!row.localChange?.trim())errors.push(`${row.path}: modified upstream file needs localChange`)
  }
  // addedFiles 按 path 排序：新条目各插各的位置。都追加在末尾时，两个都新增文件的合并请求必然在末尾冲突。
  for(let i=1;i<registry.addedFiles.length;i++){
    const previous=registry.addedFiles[i-1].path,current=registry.addedFiles[i].path
    if(Buffer.compare(Buffer.from(previous),Buffer.from(current))>0){errors.push(`${current}: addedFiles must stay sorted by path; move this entry before ${previous}`);break}
  }
  for(const row of registry.addedFiles){
    if(covered.has(row.path))errors.push(`${row.path}: duplicate addition`)
    covered.add(row.path)
    if(!actual.has(row.path))errors.push(`${row.path}: registered addition is missing`)
    if(!row.source.trim()||!row.description.trim())errors.push(`${row.path}: addition needs its source and purpose`)
  }
  const roots=new Set(rows.filter(row=>row.path.startsWith('edition/plugins/')).map(row=>row.path.split('/').slice(0,3).join('/')+'/'))
  for(const file of files){
    if([...roots].some(root=>file.path.startsWith(root))&&!covered.has(file.path))errors.push(`${file.path}: maintained package file has no source registration`)
  }
  // 每个插件目录要么登记了来源（上面的 roots），要么列在 firstPartyPlugins（本仓自己写的）。两边都不在的目录
  // 以前不受任何检查：dsh-mermaid 就这样随包了几个月，文件可以随意增改（0.2.205 审计 S3）。
  const firstParty=new Set(registry.firstPartyPlugins??[])
  const present=new Set(files.filter(file=>file.path.startsWith('edition/plugins/')&&file.path.split('/').length>3).map(file=>file.path.split('/')[2]))
  for(const name of present){
    const registered=roots.has(`edition/plugins/${name}/`)
    if(!registered&&!firstParty.has(name))errors.push(`edition/plugins/${name}: plugin has no source registration; register its upstream files, or list it in firstPartyPlugins if it was written in this repository`)
    if(registered&&firstParty.has(name))errors.push(`edition/plugins/${name}: listed in firstPartyPlugins but has upstream source rows`)
  }
  for(const name of firstParty)if(!present.has(name))errors.push(`edition/plugins/${name}: listed in firstPartyPlugins but the directory is missing`)
  return [...new Set(errors)]
}

if(process.argv[1]&&existsSync(process.argv[1])&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=resolve(process.argv[2]??dirname(fileURLToPath(new URL('../../package.json',import.meta.url))))
  // A checkout is exported from tracked and reviewed new files; ignored build output is not source.
  const files=existsSync(resolve(root,'.git'))
    ? execFileSync('git',['-C',root,'ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8'}).split('\0')
      .filter(path=>path&&existsSync(resolve(root,path)))
      .map(path=>({path,sha256:createHash('sha256').update(readFileSync(resolve(root,path))).digest('hex')}))
    : sourceFileSet(root)
  const errors=checkSources(JSON.parse(readFileSync(resolve(root,'tools/upstream/SOURCES.json'),'utf8')),files)
  if(errors.length){console.error(errors.join('\n'));process.exitCode=1}
  else console.log('Source registrations cover maintained packages and declare all local changes.')
}
