import { initializeApp, getApps } from 'firebase/app'
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth'
// The optional Firebase Web client configuration is local to each deployment.
const configs = import.meta.glob<Record<string, string>>(
  '../firebase-applet-config.json',
  { eager: true, import: 'default' },
)
const firebaseConfig = configs['../firebase-applet-config.json'] || {}
export const driveConfigured = Boolean(
  firebaseConfig.projectId && firebaseConfig.apiKey &&
  firebaseConfig.appId && firebaseConfig.authDomain,
)

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
]

const auth = driveConfigured
  ? getAuth(getApps()[0] ?? initializeApp(firebaseConfig))
  : null

const provider = new GoogleAuthProvider()
for (const scope of SCOPES) {
  provider.addScope(scope)
}

// Keep the Drive OAuth access token strictly in memory — never persist it in storage.
let cachedAccessToken: string | null = null
let isSigningIn = false

export function initGoogleAuth(
  onReady: (state: { user: User | null; token: string | null }) => void,
) {
  if (!auth) {
    onReady({ user: null, token: null })
    return () => {}
  }
  return onAuthStateChanged(auth, (user) => {
    if (user && cachedAccessToken) {
      onReady({ user, token: cachedAccessToken })
      return
    }
    if (!user) {
      cachedAccessToken = null
      onReady({ user: null, token: null })
      return
    }
    if (!isSigningIn) {
      cachedAccessToken = null
      onReady({ user, token: null })
    }
  })
}

export async function signInGoogle(): Promise<{
  user: User
  token: string
}> {
  if (!auth) throw Error('尚未設定 Google 登入，請使用本機錄音。')
  isSigningIn = true
  try {
    const result = await signInWithPopup(auth, provider)
    const credential = GoogleAuthProvider.credentialFromResult(result)
    if (!credential?.accessToken) {
      throw Error('無法取得 Google 雲端硬碟存取憑證，請重新登入。')
    }
    cachedAccessToken = credential.accessToken
    return { user: result.user, token: cachedAccessToken }
  } finally {
    isSigningIn = false
  }
}

export async function signOutGoogle(): Promise<void> {
  cachedAccessToken = null
  await auth?.signOut()
}

export function getGoogleToken(): string | null {
  return cachedAccessToken
}

export function clearGoogleToken(): void {
  cachedAccessToken = null
}
