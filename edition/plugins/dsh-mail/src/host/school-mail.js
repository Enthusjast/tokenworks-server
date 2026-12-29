// 邮箱预设、权限和设置页共享同一份学校配置。
import { MAIL_HOST } from './campus.mjs'

export { SETTINGS_NAMESPACE as MAIL_NS, PASSWORD_REF_NAME as PASSWORD_REF } from './constants.js'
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
