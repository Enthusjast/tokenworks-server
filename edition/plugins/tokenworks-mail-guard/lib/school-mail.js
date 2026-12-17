// 学校邮箱的常量，本插件的发信拦截（lib/guard.js）、学校邮箱预设（lib/defaults.js）和设置页（src/client.ts）共用这一份。
// edition/distribution.json（dsh-mail-assistant 的补丁）里另有同样的服务器设置，
// 由 tools/test/school-mail-constants.test.mjs 核对两边一致。
// 学校邮件服务器的主机名是学校常量，取自 edition/shared/campus.mjs；设置命名空间、口令引用、端口和地址格式
// 是邮件助手的配置约定和本插件的拦截规则，留在这里。
import { MAIL_HOST } from './campus.mjs'

export const MAIL_NS = 'dsh-mail-assistant'
export const PASSWORD_REF = 'DSH_MAIL_ASSISTANT_PASSWORD'
export const SCHOOL_HOST = MAIL_HOST
export const MAIL_URL = `https://${SCHOOL_HOST}`
// 教工 @ustc.edu.cn，学生 @mail.ustc.edu.cn。
export const SCHOOL_MAIL = /^[a-z0-9._%+-]{1,64}@(?:mail\.)?ustc\.edu\.cn$/
export const SCHOOL_SERVERS = {
  imapHost: SCHOOL_HOST, imapPort: 993, imapTls: 'implicit',
  smtpHost: SCHOOL_HOST, smtpPort: 465, smtpTls: 'implicit',
}
// 一组服务器设置：第一个键是主机，主机空着时整组补上。
export const SERVER_GROUPS = [['imapHost', 'imapPort', 'imapTls'], ['smtpHost', 'smtpPort', 'smtpTls']]
