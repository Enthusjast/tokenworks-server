// 确认条要显示哪些技能（审计 A4）。纯函数，便于单测。
// data 是宿主 tokenworksWorkspaceSkills.pending 的结果：{projectRoot, skills:[{name, description, path, sha256, shadows}]}。

/** 一条待允许技能的标识：项目文件夹 + 名字 + 内容指纹。内容改了就是另一条，会重新询问。 */
export function skillKey(projectRoot,skill){
  return JSON.stringify([projectRoot??'',skill.name,skill.tooLarge?'too-large':skill.sha256])
}

/** 去掉本次运行里点过「暂不启用」的；没有剩下的就不显示确认条（返回 null）。 */
export function dockView(data,postponed=new Set()){
  if(!data||!Array.isArray(data.skills))return null
  const skills=data.skills
    .filter(skill=>skill&&typeof skill.name==='string'&&(skill.tooLarge===true||typeof skill.sha256==='string'&&skill.sha256))
    .map(skill=>({...skill,tooLarge:skill.tooLarge===true,key:skillKey(data.projectRoot,skill)}))
    .filter(skill=>!postponed.has(skill.key))
  // 文件夹太大、算不出指纹的不能允许，只列出说明；「全部允许」只含能允许的。
  return skills.length?{projectRoot:data.projectRoot,skills,allowable:skills.filter(skill=>!skill.tooLarge)}:null
}
