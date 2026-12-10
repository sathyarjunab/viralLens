import type { UserDto } from '@docchat/shared';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserDto;
      sessionId?: string;
      id?: string;
    }
  }
}

export {};
