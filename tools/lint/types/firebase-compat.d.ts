// V22.2: kiểu tối thiểu cho Firebase JS SDK bản "compat" (window.firebase, nạp lười từ gstatic) — chỉ những gì app dùng.
// Dữ liệu đọc về từ Cloud là JSON chưa kiểm (giá trị nút) nên giữ là FbJson; nơi dùng tự kiểm hình dạng trước khi đọc sâu.

/** Giá trị JSON đọc từ Realtime Database (chưa kiểm hình dạng). */
type FbJson = any;

interface FbDataSnapshot {
  readonly key: string | null;
  val(): FbJson;
  exists(): boolean;
  forEach(action: (child: FbDataSnapshot) => boolean | void): boolean;
  child(path: string): FbDataSnapshot;
  hasChild?(path: string): boolean;
  numChildren?(): number;
  readonly ref?: FbReference;
}

interface FbTransactionResult {
  committed: boolean;
  snapshot: FbDataSnapshot | null;
}

type FbEventType = "value" | "child_added" | "child_changed" | "child_removed" | "child_moved";

interface FbQuery {
  once(eventType: FbEventType): Promise<FbDataSnapshot>;
  on(eventType: FbEventType, callback: (snap: FbDataSnapshot) => void, cancel?: (err: Error) => void): (snap: FbDataSnapshot) => void;
  off(eventType?: FbEventType, callback?: (snap: FbDataSnapshot) => void): void;
  orderByKey(): FbQuery;
  orderByChild(path: string): FbQuery;
  limitToLast(n: number): FbQuery;
  limitToFirst(n: number): FbQuery;
  startAt(value: string | number | null, key?: string): FbQuery;
  endAt(value: string | number | null, key?: string): FbQuery;
  equalTo(value: string | number | boolean | null, key?: string): FbQuery;
}

interface FbOnDisconnect {
  set(value: FbJson): Promise<void>;
  update(values: Record<string, FbJson>): Promise<void>;
  remove(): Promise<void>;
  cancel(): Promise<void>;
}

interface FbReference extends FbQuery {
  readonly key: string | null;
  child(path: string): FbReference;
  set(value: FbJson): Promise<void>;
  update(values: Record<string, FbJson>): Promise<void>;
  remove(): Promise<void>;
  push(value?: FbJson): FbReference & Promise<void>;
  transaction(update: (current: FbJson) => FbJson, onComplete?: (err: Error | null, committed: boolean, snap: FbDataSnapshot | null) => void, applyLocally?: boolean): Promise<FbTransactionResult>;
  onDisconnect(): FbOnDisconnect;
}

interface FbDatabase {
  ref(path?: string): FbReference;
  goOnline?(): void;
  goOffline?(): void;
}

interface FbUser {
  delete(): Promise<void>;
  readonly uid: string;
  readonly email: string | null;
  getIdToken(forceRefresh?: boolean): Promise<string>;
  getIdTokenResult?(forceRefresh?: boolean): Promise<{ claims: Record<string, FbJson>; token: string; authTime: string }>;
  reauthenticateWithCredential(credential: FbJson): Promise<FbUserCredential>;
  updatePassword(newPassword: string): Promise<void>;
}

interface FbUserCredential { user: FbUser | null }

interface FbAuth {
  readonly currentUser: FbUser | null;
  signInWithEmailAndPassword(email: string, password: string): Promise<FbUserCredential>;
  createUserWithEmailAndPassword(email: string, password: string): Promise<FbUserCredential>;
  signOut(): Promise<void>;
  setPersistence(persistence: string): Promise<void>;
  onAuthStateChanged(next: (user: FbUser | null) => void, error?: (err: Error) => void): () => void;
}

interface FbAppCheck {
  activate(provider: FbJson, isTokenAutoRefreshEnabled?: boolean): void;
  getToken(forceRefresh?: boolean): Promise<{ token: string }>;
  setTokenAutoRefreshEnabled?(enabled: boolean): void;
}

interface FbApp {
  readonly name: string;
  auth(): FbAuth;
  database(url?: string): FbDatabase;
  appCheck(): FbAppCheck;
  delete?(): Promise<void>;
}

/** window.firebase — Firebase compat SDK do script gstatic gắn (chỉ đọc qua core/app-globals.js: firebaseSdk()). */
interface FbAuthNamespace {
  (app?: FbApp): FbAuth;
  Auth: { Persistence: Record<"LOCAL" | "SESSION" | "NONE" | string, string> };
  EmailAuthProvider: { credential(email: string, password: string): FbJson };
}
interface FbDatabaseNamespace {
  (app?: FbApp): FbDatabase;
  ServerValue: { TIMESTAMP: FbServerTimestamp };
}
interface FbAppCheckNamespace {
  (app?: FbApp): FbAppCheck;
  ReCaptchaEnterpriseProvider?: new (siteKey: string) => FbJson;
  ReCaptchaV3Provider?: new (siteKey: string) => FbJson;
}
interface FbNamespace {
  apps: FbApp[];
  initializeApp(config: Record<string, unknown>, name?: string): FbApp;
  auth: FbAuthNamespace;
  database: FbDatabaseNamespace;
  appCheck?: FbAppCheckNamespace;
}
