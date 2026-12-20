import {
  accountResult, baseURLSchema, beginResult, callbackInfoResult, callbackURLSchema, completeLoginResult, configurationResult, configurationTargetSchema, openConfigurationResult, jsonParameter, managementResult, loginIdSchema, loginResult,
  modelCatalogModeSchema, profileIdSchema, reconcileOptionsSchema, restartResult, runtimeModelsSchema, resourcesResult, enterpriseSelectionResult, enterpriseSelectionOptionsSchema,
  importSessionParameters, importSessionResult, migrateToRuntimeParameters, migrateToRuntimeResult,
} from './typert-schemas.js'

const pkg = '@eduwork/dsh-oidc'
const source = { file: 'lib/index.js', line: 1, column: 1 }
const profile = () => jsonParameter('profileID', profileIdSchema, `${pkg}#ProfileID`)
const login = () => jsonParameter('loginID', loginIdSchema, `${pkg}#LoginID`)
const options = () => jsonParameter('options', reconcileOptionsSchema, `${pkg}#ReconcileOptions`)
const baseURL = () => jsonParameter('baseURL', baseURLSchema, `${pkg}#BaseURL`)
const modelMode = () => jsonParameter('modelMode', modelCatalogModeSchema, `${pkg}#ModelCatalogMode`)
const models = () => jsonParameter('models', runtimeModelsSchema, `${pkg}#RuntimeModels`)
const descriptor = (method, parameters, result) => ({
  id: `${pkg}#oidcAccounts/${method}`, service: 'oidcAccounts', namespace: 'oidcAccounts', method,
  invocation: { kind: 'direct' }, parameters, result, sourceLocation: source,
})

export const TYPERT = {
  package: pkg, face: 'host', schemas: [],
  invocations: [
    descriptor('configuration', [], configurationResult),
    descriptor('openConfiguration', [jsonParameter('target', configurationTargetSchema, `${pkg}#ConfigurationTarget`)], openConfigurationResult),
    descriptor('status', [profile()], accountResult),
    descriptor('resources', [profile()], resourcesResult),
    descriptor('begin', [profile()], beginResult),
    descriptor('loginStatus', [login()], loginResult),
    descriptor('cancelLogin', [login()], loginResult),
    descriptor('completeLogin', [login(), jsonParameter('callbackURL', callbackURLSchema, `${pkg}#CallbackURL`)], completeLoginResult),
    descriptor('callbackInfo', [], callbackInfoResult),
    descriptor('reconcile', [profile(), options()], accountResult),
    descriptor('selectEnterpriseModel', [profile(), jsonParameter('options', enterpriseSelectionOptionsSchema, `${pkg}#EnterpriseSelectionOptions`)], enterpriseSelectionResult),
    descriptor('logout', [profile()], accountResult),
    descriptor('management', [], managementResult),
    descriptor('activate', [profile()], managementResult),
    descriptor('configure', [profile()], managementResult),
    descriptor('addCustom', [baseURL()], managementResult),
    descriptor('updateCustom', [profile(), baseURL()], managementResult),
    descriptor('removeProfile', [profile()], managementResult),
    descriptor('configureModels', [profile(), modelMode(), models()], managementResult),
    descriptor('restart', [], restartResult),
    // 凭据迁移只出现在 Host face：renderer face 不生成这两个方法的调用桩，结果也不含令牌。
    // 网关按描述符顺序逐个传参；字段 schema 取自导出的整体参数 schema，避免两处校验漂移。
    descriptor('importSession', [
      jsonParameter('profileID', importSessionParameters.shape.profileID, `${pkg}#ImportSessionProfileID`),
      jsonParameter('session', importSessionParameters.shape.session, `${pkg}#ImportSession`),
    ], importSessionResult),
    descriptor('migrateToRuntime', [
      jsonParameter('profileID', migrateToRuntimeParameters.shape.profileID, `${pkg}#MigrateToRuntimeProfileID`),
    ], migrateToRuntimeResult),
  ],
  model: { services: [], events: [], objects: [] },
}

export default TYPERT
