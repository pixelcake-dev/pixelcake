/**
 * Project Types
 * A project is a named set of canvases kept in the browser and saved to /
 * opened from a `.pixelcake.json` file (see docs/project-file.md).
 */

import type {
  CanvasArea,
  CanvasMark,
  ConnectionTemplate,
  DeviceTemplate,
  GlobalNetworkSettings,
  NetworkConnection,
  NetworkDevice,
} from './network';

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

/** Everything one canvas draws: what the network store holds for the canvas on screen */
export interface CanvasData {
  devices: NetworkDevice[];
  connections: NetworkConnection[];
  /** The areas drawn behind the devices; left out when the canvas has none */
  areas?: CanvasArea[];
  /** What was written on it with the marker; left out when nothing was */
  marks?: CanvasMark[];
  viewport: CanvasViewport;
  /** Number used by the next `dev-N` id */
  deviceCounter: number;
  /** Number used by the next `conn-N` id */
  connectionCounter: number;
}

/** A canvas as kept in the project (and in the project file) */
export interface StoredCanvas extends CanvasData {
  id: string;
  name: string;
}

/** Custom templates travelling with a project, so it opens correctly elsewhere */
export interface ProjectTemplates {
  devices: DeviceTemplate[];
  connections: ConnectionTemplate[];
}

export const PROJECT_FILE_FORMAT = 'pixelcake-project';
/**
 * The version a project file is written in unless its drawing needs the next
 * one (see `projectFileVersion` in utils/projectFile.ts and
 * docs/project-file.md): what a 0.9.5 reader opens.
 */
export const PROJECT_FILE_VERSION = 1;

/** The newest version this app reads: 2, for a drawing with sub-interfaces, a native VLAN or a forward with a VLAN */
export const PROJECT_FILE_LATEST_VERSION = 2;

/** The versions a project file is written in */
export type ProjectFileVersion = 1 | 2;

/** The content of a `.pixelcake.json` file, version 1 or 2 */
export interface ProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  version: ProjectFileVersion;
  name: string;
  description: string;
  /** ISO 8601 timestamp of the save */
  savedAt: string;
  settings: GlobalNetworkSettings;
  activeCanvasId: string;
  canvases: StoredCanvas[];
  templates: ProjectTemplates;
}
