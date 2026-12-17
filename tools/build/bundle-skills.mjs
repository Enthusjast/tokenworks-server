import {cpSync,existsSync} from 'node:fs'
import {basename,join} from 'node:path'

/** Keep complete skill bundles and their relative reference paths in one policy-controlled catalog. */
export function copyBundledSkills(root, destination, distribution) {
  const skills = join(destination, 'skills')
  for (const skill of distribution.skills) cpSync(join(root, skill.source), join(skills, skill.name), {recursive:true})
  // edition/skills stays correct for the EduWork-based release; the new base overlays its own text.
  for (const skill of distribution.skills) {
    const override = join(root, 'edition/desktop/official-skills', basename(skill.source))
    if (existsSync(override)) cpSync(override, join(skills, skill.name), {recursive:true})
  }
  for (const name of ['browser','skill-creator']) cpSync(join(root,'edition/skills',name),join(skills,name),{recursive:true})
  const studio=join(root,'edition/plugins/dsh-knowledge-studio')
  cpSync(join(studio,'packages/artifact-services/skills'),skills,{recursive:true})
  cpSync(join(studio,'skills/knowledge-studio'),join(skills,'knowledge-studio'),{recursive:true})
}

/** Retain the official preset composition, changing only its existing filesystem provider. */
export function controlledSkillPlugins(plugins) {
  return plugins.map(row=>row.name==='@deepseek-ai/dsh-skill-filesystem'
    ? {...row,name:'@chatecnu-work/dsh-skill-control-native'} : row)
}
