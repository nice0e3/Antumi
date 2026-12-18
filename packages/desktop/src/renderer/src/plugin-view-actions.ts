import type { PluginCommandArgs, PluginViewAction, PluginViewTarget } from '@antumi/protocol'

type Values = Record<string, string | boolean>

// What a view's button runs: its command with what the user is looking at. The action's own args
// travel as params, apart from the app's own keys (the target, the view), which a plugin cannot
// overwrite. A chat card belongs to no declared view (view null), so it names none.
export function actionCommandArgs(action: Pick<PluginViewAction, 'args'>, view: string | null, values: Values | undefined, target: PluginViewTarget | null | undefined): PluginCommandArgs {
  const params = action.args && Object.keys(action.args).length > 0 ? action.args : undefined
  return { ...(params ? { params } : {}), ...(view ? { view: { id: view, ...(values && Object.keys(values).length > 0 ? { values } : {}) } } : {}), ...(target ? { target } : {}) }
}
