
export interface Message {
  role: 'user' | 'model';
  content: string;
  timestamp: Date;
}

export interface AssistantConfig {
  name: string;
  personality: string;
  avatarUrl: string;
}

export enum AppStatus {
  IDLE = 'IDLE',
  THINKING = 'THINKING',
  ERROR = 'ERROR'
}
