export type ObjectId = string;
export type RevisionId = string;
export type VaultId = string;

export type EncryptedObjectKind =
  | "note"
  | "attachment"
  | "thumbnail"
  | "manifest"
  | "settings";

export interface EncryptedObjectRef {
  objectId: ObjectId;

  revisionId: RevisionId;

  encryptedBytes: number;

  ciphertextSha256: string;
}

export interface AttachmentRef {
  id: string;

  object: EncryptedObjectRef;

  thumbnail?: EncryptedObjectRef;

  originalName: string;

  mime: string;

  originalBytes: number;

  storedBytes: number;

  width?: number;
  height?: number;

  createdAt: number;
}

export interface TaskV2 {
  id: string;

  text: string;

  completed: boolean;

  createdAt: number;

  updatedAt: number;

  dueAt?: number;

  priority?: 0 | 1 | 2 | 3;
}

export interface NoteV2 {
  schemaVersion: 2;

  id: string;

  title: string;

  body: string;

  folder: string;

  tags: string[];

  color: string;

  pinned: boolean;

  archived: boolean;

  deleted: boolean;

  createdAt: number;

  updatedAt: number;

  attachments: AttachmentRef[];
}

export interface ManifestEntry {
  noteId: string;

  current: EncryptedObjectRef;

  previousRevisionId?: RevisionId;
}

export interface VaultManifestV2 {
  schemaVersion: 2;

  vaultId: VaultId;

  generation: number;

  previousManifestId: RevisionId | null;

  notes: ManifestEntry[];

  settings?: EncryptedObjectRef;

  updatedAt: number;
}

export interface CloudObject {
  ref: EncryptedObjectRef;

  ciphertext: ArrayBuffer;
}

export interface CloudHead {
  vaultId: VaultId;

  generation: number;

  manifest: EncryptedObjectRef;

  savedAt: number;
}

export interface PublishManifestRequest {
  operationId: string;

  expectedHead: RevisionId | null;

  manifest: EncryptedObjectRef;

  stagedObjects: EncryptedObjectRef[];
}

export interface PublishManifestResult {
  head: CloudHead;

  alreadyCommitted: boolean;
}

export interface StorageProvider {
  getHead(): Promise<CloudHead | null>;

  getObject(
    ref: EncryptedObjectRef,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer>;

  stageObject(
    object: CloudObject,
    operationId: string,
    signal?: AbortSignal,
  ): Promise<void>;

  publishManifest(
    request: PublishManifestRequest,
    signal?: AbortSignal,
  ): Promise<PublishManifestResult>;

  getOperationStatus(
    operationId: string,
  ): Promise<
    | {
        state: "committed";
        head: CloudHead;
      }
    | {
        state: "pending";
      }
    | {
        state: "unknown";
      }
  >;
}
