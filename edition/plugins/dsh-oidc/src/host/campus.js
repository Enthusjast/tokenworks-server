import OidcAccountService from './index.js'

/** School profiles remain Host-only and come exclusively from verified publisher content. */
export default class CampusAccounts extends OidcAccountService {
  static inject = ['credentials', 'llm', 'tokenworksConfiguration', 'desktopServices']
  constructor(ctx, config) {
    super(ctx, { ...config, profiles: ctx.tokenworksConfiguration.organizations })
  }
}
