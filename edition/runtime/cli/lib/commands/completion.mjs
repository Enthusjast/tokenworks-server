// completion <bash|zsh|fish>（§9.1）：打印补全脚本。命令表在这里，入口按它核对每个名字都有实现。
import { EXIT, failure } from '../errors.mjs'

export const COMMAND_NAMES = Object.freeze([
  'start', 'stop', 'restart', 'status', 'url', 'logs', 'health',
  'login', 'logout', 'whoami',
  'doctor', 'version', 'update', 'rollback', 'token',
  'plugin', 'service', 'config', 'remote', 'approvals', 'api', 'watch', 'proxy-check', 'component', 'connector',
  'support-bundle', 'uninstall', 'completion', 'help',
])
const SUBCOMMANDS = Object.freeze({
  config: 'get set unset import',
  remote: 'init status pending confirm cancel passphrase',
  plugin: 'list install remove doctor audit new validate test ls why outdated view info licenses version-exemptions',
  approvals: 'list allow deny',
  api: 'status token',
  connector: 'status pending confirm cancel devices revoke grant',
  component: 'list install remove verify',
  service: 'install uninstall status',
  token: 'rotate',
  completion: 'bash zsh fish',
})
const FLAGS = '--json --yes --no-input --instance --help'
const COMMANDS = COMMAND_NAMES.join(' ')

const BASH = `# tokenworks 补全（tokenworks completion bash）
_tokenworks() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  case "\$prev" in
${Object.entries(SUBCOMMANDS).map(([name, words]) => `    ${name}) COMPREPLY=( \$(compgen -W "${words}" -- "\$cur") ); return ;;`).join('\n')}
  esac
  if [[ "\$cur" == -* ]]; then
    COMPREPLY=( \$(compgen -W "${FLAGS}" -- "\$cur") )
  else
    COMPREPLY=( \$(compgen -W "${COMMANDS}" -- "\$cur") )
  fi
}
complete -F _tokenworks tokenworks
`

const ZSH = `#compdef tokenworks
# tokenworks 补全（tokenworks completion zsh）
_tokenworks() {
  local -a commands
  commands=(${COMMANDS})
  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi
  case "\${words[2]}" in
${Object.entries(SUBCOMMANDS).map(([name, words]) => `    ${name}) _values 'action' ${words} ;;`).join('\n')}
    *) _files ;;
  esac
}
compdef _tokenworks tokenworks
`

const FISH = `# tokenworks 补全（tokenworks completion fish）
complete -c tokenworks -f
complete -c tokenworks -n '__fish_use_subcommand' -a '${COMMANDS}'
${Object.entries(SUBCOMMANDS).map(([name, words]) => `complete -c tokenworks -n '__fish_seen_subcommand_from ${name}' -a '${words}'`).join('\n')}
${FLAGS.split(' ').map(flag => `complete -c tokenworks -l ${flag.slice(2)}`).join('\n')}
`

const SCRIPTS = Object.freeze({ bash: BASH, zsh: ZSH, fish: FISH })

/** @returns {string|null} 不支持的 shell 返回 null */
export function completionScript(shell) {
  return Object.hasOwn(SCRIPTS, shell) ? SCRIPTS[shell] : null
}

export async function completion(args) {
  const [shell] = args
  const script = completionScript(shell)
  if (script === null) throw failure('usage', '用法：tokenworks completion bash|zsh|fish')
  process.stdout.write(script)
  return EXIT.ok
}
