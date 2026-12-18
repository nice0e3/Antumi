import { useEffect } from 'react'
import { DefaultTheme, NavigationContainer, StackActions, createNavigationContainerRef, type Theme as NavTheme } from '@react-navigation/native'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { Platform, useColorScheme } from 'react-native'
import { setNavigationAdapter, syncNativeRoutes, useNavigation, type RootParamList } from './navigation'
import { useTheme } from './theme'
import { QuotaScreen } from './components/quota'
import { AgentScreen } from './screens/AgentScreen'
import { ChatScreen } from './screens/ChatScreen'
import { ComputersScreen } from './screens/ComputersScreen'
import { DelegationsScreen } from './screens/DelegationsScreen'
import { HandoffScreen } from './screens/HandoffScreen'
import { HomeScreen } from './screens/HomeScreen'
import { NewScreen } from './screens/NewScreen'
import { PairScreen } from './screens/PairScreen'
import { RoutineScreen } from './screens/RoutineScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { SshKeysScreen } from './screens/SshKeysScreen'
import { SshPairScreen } from './screens/SshPairScreen'
import { SshScreen } from './screens/SshScreen'
import { TaskScreen } from './screens/TaskScreen'

type Props<K extends keyof RootParamList> = NativeStackScreenProps<RootParamList, K>

const Stack = createNativeStackNavigator<RootParamList>()
// Drawn over the screen below, which stays in view behind the sheet's backdrop.
const SHEET = { presentation: 'transparentModal', animation: 'fade_from_bottom', contentStyle: { backgroundColor: 'transparent' } } as const
const navigationRef = createNavigationContainerRef<RootParamList>()

function PairRoute({ route }: Props<'pair'>) {
  const current = useNavigation((state) => state.stack.at(-1))
  return <PairScreen key={route.key} route={current?.name === 'pair' ? current : { name: 'pair', link: route.params?.link }} />
}

function RoutineRoute({ route }: Props<'routine'>) { return <RoutineScreen id={route.params.id} /> }
function ChatRoute({ route }: Props<'chat'>) { return <ChatScreen id={route.params.id} /> }
function DelegationsRoute({ route }: Props<'delegations'>) { return <DelegationsScreen id={route.params.id} /> }
function AgentRoute({ route }: Props<'agent'>) { return <AgentScreen id={route.params.id} /> }
function HandoffRoute({ route }: Props<'handoff'>) { return <HandoffScreen id={route.params.id} /> }
function QuotaRoute({ route }: Props<'quota'>) { return <QuotaScreen target={route.params.target} /> }
function TaskRoute({ route }: Props<'task'>) { return <TaskScreen id={route.params.id} sendBack={route.params.sendBack ?? false} /> }
// Both new routes are the one sheet, opened on the kind its tab makes.
function NewConversationRoute({ route }: Props<'new'>) { return <NewScreen initial="conversation" agent={route.params?.agent} /> }
function NewTaskRoute() { return <NewScreen initial="task" /> }
function SshRoute({ route }: Props<'ssh'>) { return <SshScreen computerKey={route.params.computer} /> }

function sync(): void {
  syncNativeRoutes(navigationRef.getState()?.routes.map((route) => ({ key: route.key, name: route.name, params: route.params as Record<string, unknown> | undefined })) ?? [])
}

// React Navigation's action types cannot express the dynamic route union its screens share.
function installAdapter(): void {
  setNavigationAdapter({
    push: (name, params) => navigationRef.dispatch(StackActions.push(name, params)),
    goBack: () => {
      if (!navigationRef.isReady() || !navigationRef.canGoBack()) return false
      navigationRef.goBack()
      return true
    },
    reset: (routes) => navigationRef.reset({ index: routes.length - 1, routes: routes.map((each) => ({ name: each.name, params: each.params })) })
  })
}

export function NativeNavigator() {
  const theme = useTheme()
  const dark = useColorScheme() === 'dark'
  useEffect(() => () => setNavigationAdapter(null), [])
  const navTheme: NavTheme = {
    ...DefaultTheme,
    dark,
    colors: { ...DefaultTheme.colors, background: theme.bg, card: theme.bg, text: theme.text, border: theme.border, primary: theme.primary, notification: theme.waiting }
  }
  return (
    <NavigationContainer ref={navigationRef} theme={navTheme} onReady={() => { installAdapter(); sync() }} onStateChange={sync}>
      <Stack.Navigator screenOptions={{
        headerShown: false, animation: 'default', gestureEnabled: true, contentStyle: { backgroundColor: theme.bg },
        // On iOS each screen's controller sets the status bar, and the iOS 27 SDK ignores the app-wide
        // style expo-status-bar sets, so a theme picked here against the system's would leave icons
        // the colour of the page. Android keeps expo-status-bar.
        ...(Platform.OS === 'ios' ? { statusBarStyle: dark ? 'light' as const : 'dark' as const } : {})
      }}>
        <Stack.Screen name="computers" component={ComputersScreen} />
        <Stack.Screen name="pair" component={PairRoute} />
        {/* The home screen with the four tabs; tasks, agents and settings for a computer are tabs of it. */}
        <Stack.Screen name="conversations" component={HomeScreen} />
        <Stack.Screen name="routine" component={RoutineRoute} />
        <Stack.Screen name="chat" component={ChatRoute} />
        <Stack.Screen name="delegations" component={DelegationsRoute} />
        <Stack.Screen name="agent" component={AgentRoute} />
        <Stack.Screen name="handoff" component={HandoffRoute} />
        <Stack.Screen name="new" component={NewConversationRoute} options={SHEET} />
        <Stack.Screen name="quota" component={QuotaRoute} />
        <Stack.Screen name="task" component={TaskRoute} />
        <Stack.Screen name="newTask" component={NewTaskRoute} options={SHEET} />
        <Stack.Screen name="ssh" component={SshRoute} />
        <Stack.Screen name="sshPair" component={SshPairScreen} />
        <Stack.Screen name="sshKeys" component={SshKeysScreen} />
        {/* Settings with no computer picked; a computer's are the 我的 tab. */}
        <Stack.Screen name="settings" component={SettingsScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}
