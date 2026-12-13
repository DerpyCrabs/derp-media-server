import { modelOwner, type JSX } from 'effectweb'
import type { FileItem } from '@/lib/files/types'
import type {
  VirtualCapability,
  VirtualDirectory,
  VirtualEntry,
  VirtualOpenTarget,
} from '@/lib/files/virtual-directory'
import type { FileBrowserActionOverrides } from './file-browser-action-overrides'
import type { ModalOverlayScope } from './modal-overlay-scope'
export type VirtualDirectoryFeatureOptions = Readonly<{
  currentPath: () => string
  files: () => FileItem[]
  directory: () => VirtualDirectory | undefined
  entry: (file: FileItem) => VirtualEntry | undefined
  setError: (message: string) => void
  openTarget?: (file: FileItem, target: VirtualOpenTarget) => void
}>
export type VirtualDirectoryModal = Readonly<{
  provider: string
  render: (overlayScope?: ModalOverlayScope) => JSX.Element
}>
export type VirtualDirectoryFeature = Readonly<{
  canCreateFile: boolean
  canCreateFolder: boolean
  openCreateFolder: () => boolean
  open: (file: FileItem) => boolean
  download: (file: FileItem) => boolean
  handleAction: (
    action: VirtualCapability,
    file: FileItem,
    callbacks: { rename: (file: FileItem) => void; remove: (file: FileItem) => void },
  ) => void
  actionOverrides?: FileBrowserActionOverrides
  modal?: VirtualDirectoryModal
}>
export function createVirtualDirectoryFeature(_options: VirtualDirectoryFeatureOptions) {
  const owner = modelOwner<Record<string, never>>({})
  return {
    source: owner.source,
    read: owner.read,
    dispose: () => owner.dispose(),
    snapshot: (
      _state: ReturnType<typeof owner.read>,
      _directory: VirtualDirectory | undefined,
      _files: readonly FileItem[],
      _entry: (file: FileItem) => VirtualEntry | undefined,
    ): VirtualDirectoryFeature | undefined => undefined,
  }
}
