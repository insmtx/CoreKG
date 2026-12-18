export type Severity = 'P0' | 'P1' | 'P2' | 'P3';

export type DefectCategory = 'UI' | 'Interaction' | 'Logic' | 'Runtime' | 'Performance';

export type DefectSource = 'deterministic' | 'ai';

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ConsoleEntry {
  type: string;
  text: string;
}

export interface NetworkEntry {
  kind: 'response' | 'failed';
  method: string;
  url: string;
  status?: number;
  error?: string;
}

export interface DomElement {
  tag: string;
  role?: string;
  name?: string;
  text?: string;
  type?: string;
  visible: boolean;
  inViewport: boolean;
  rect?: { x: number; y: number; width: number; height: number };
  disabled?: boolean;
}

export interface DomSummary {
  url: string;
  title: string;
  viewport: ViewportSize;
  scroll: { width: number; height: number };
  elements: DomElement[];
  dialogs: string[];
  truncated: boolean;
}

export interface PageEvidence {
  checkpoint?: string;
  pageUrl: string;
  title: string;
  expected: string[];
  action?: string;
  module?: string;
  steps?: string[];
  screenshotPath?: string;
  domSummary: DomSummary;
  ariaSnapshot?: string;
  actions: string[];
  console: ConsoleEntry[];
  pageErrors: string[];
  network: NetworkEntry[];
  timestamp: string;
}

export interface DefectEvidence {
  screenshot?: string;
  trace?: string;
  logs?: string;
  har?: string;
}

export interface Defect {
  id: string;
  fingerprint: string;
  title: string;
  category: DefectCategory;
  severity: Severity;
  confidence: number;
  source: DefectSource;
  module: string;
  page: string;
  step: string;
  steps: string[];
  description: string;
  evidence: DefectEvidence;
  suggestion?: string;
  falsePositive: boolean;
  testSlug?: string;
  recordedAt?: string;
}
