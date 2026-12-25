// V22.2: kiểu dữ liệu riêng của lớp đồng bộ Cloud (cloud-sync/) — một lượt đẩy thay đổi lên Firebase.

/** Dấu giờ máy chủ Firebase ({".sv": "timestamp"}) — chỉ dùng để ghi. */
interface FbServerTimestamp { ".sv": string }

/** Tháng (meta) đã đổi, chờ đẩy lên Cloud (collectCloudDirtyWork). */
interface CloudDirtyMetaItem {
  mk: string;
  key: string;
  localObj: Record<string, any>;
  localStr: string;
  baseStr: string | null;
  forceOverwrite: boolean;
}

/** Ngày đã đổi, chờ đẩy lên Cloud (collectCloudDirtyWork). */
interface CloudDirtyDayItem {
  mk: string;
  dk: string;
  key: string;
  localObj: HniDay;
  localStr: string;
  baseStr: string | null;
  forceOverwrite: boolean;
  softForce: boolean;
}

/** Ngày đã ghi xong trong lượt đẩy, chờ dọn phần NV / bản chiếu (cleanedDayKeys). */
interface CloudCleanedDayInfo { hardWipe: boolean; locked: boolean; seenSlotMergedAt: Record<string, any> | null }

/** Ngữ cảnh dùng chung của 1 lượt đẩy (pushDirtyChangesToCloud) cho các hàm con. */
interface CloudPushCtx {
  readonly storeId: string;
  readonly who: string;
  readonly srvTs: FbServerTimestamp | number;
  readonly nowTs: number;
  readonly allowForceBatch: boolean;
  readonly isActive: boolean;
  readonly committedDayKeys: Set<string>;
  readonly addCommittedStaffPath: (dKey: string, pth: string) => void;
  readonly cleanedDayKeys: Map<string, CloudCleanedDayInfo>;
  readonly uncommittedPruneMonths: Set<string>;
  readonly flushHydratedSlotKeys: Set<string>;
  readonly syncedProjDays: Record<string, Record<string, HniDay>>;
  readonly deletedProjDays: Record<string, string[]>;
  readonly deferredPostProjCleanups: Array<() => unknown>;
  readonly syncedProjMetas: Record<string, Record<string, any>>;
  readonly batchUpdates: Record<string, any>;
  readonly batchMetaItems: CloudDirtyMetaItem[];
  readonly batchDayItems: CloudDirtyDayItem[];
  readonly batchDeletedDayItems: CloudDirtyDayItem[];
  readonly pendingResets: string[];
  readonly pendingPrunes: string[];
  readonly pendingResetMetaBases: Record<string, string>;
  anySucceeded: boolean;
  anyBaseAbsorbed: boolean;
  needUiRefresh: boolean;
  staffAnySkippedHydrating: boolean;
  nonHydratingRetryNeeded: boolean;
}

/** Bản ghi xung đột / bản cất (localStorage + stores/<sid>/conflicts/<mk>/<id>). */
interface CloudConflictRecord {
  id: string;
  ts: number;
  time: string;
  mk: string;
  dk: string;
  reason: string;
  who: string;
  kind: string;
  cells?: HniDayCell[];
  sig?: string;
  day?: HniDay | null;
  src?: "local" | "cloud";
  onCloud?: boolean;
  /** V26.4: đã lưu lên Cloud (sau này Cloud không còn = máy khác đã bấm "Xong, ẩn"). */
  up?: boolean;
  /** V26.4: bản cất đã qua bộ lọc báo nhầm mới; bản không có dấu này là của app cũ. */
  chk?: boolean;
}

/** Ngữ cảnh của 1 NGÀY đang đẩy (NV): dùng chung giữa phần chung dayShared và từng cột dayStaff. */
interface CloudStaffDayCtx {
  readonly baseObj: HniDay;
  readonly writerSet: Set<number>;
  readonly pushedSlotSlices: Map<number, string>;
  readonly rejectedCcqSlots: Set<number>;
  staffAnyWrite: boolean;
  staffAnySlotAbsorbed: boolean;
  staffOversized: boolean;
  itemSkippedHydrating: boolean;
}

/** Cấu hình Cloud đã lưu (Firebase + cửa hàng + cổng Worker). */
interface CloudConfig {
  apiKey?: string;
  authDomain?: string;
  databaseURL?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  storeId?: string;
  authStoreId?: string;
  appCheckSiteKey?: string;
  appCheckProvider?: string;
  appCheckDebugToken?: string;
  /** true khi Firebase Console đã Enforce App Check: phải có mã rồi mới kết nối dữ liệu. */
  appCheckEnforced?: boolean;
  gatewayUrl?: string;
  requireCloudLogin?: boolean;
  [k: string]: unknown;
}

/** Nút JSON có payload trên Cloud (dayStaff/dayShared/dayPublic/daySlots/metaStaff...). */
interface CloudPayloadNode {
  payload?: string;
  updatedAt?: number;
  updatedBy?: string;
  clientId?: string;
  slot?: number;
  [k: string]: any;
}

/** Dấu "máy này vừa xoá nút ngày" để bỏ qua tiếng vọng realtime của chính mình. */
interface CloudSelfDeletedEntry {
  clientId: string;
  updatedAt: number;
  payload: string | undefined;
  allowPayloadMatch: boolean;
  at: number;
}

/** Lỗi Firebase (Auth / RTDB) — chỉ các trường app đọc. */
interface FbError { code?: string; message?: string }
