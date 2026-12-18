import "express";

interface RequestCurrentUser {
  _id?: unknown;
  type?: string;
  email?: string;
  via?: string;
  api_key_id?: unknown;
  actor_id?: unknown;
  workspace_role?: string;
  [key: string]: unknown;
}

interface RequestUserPayload {
  currentUser?: RequestCurrentUser;
  [key: string]: unknown;
}

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      user?: RequestUserPayload;
      admin?: Record<string, unknown>;
      sanitizedQuery?: Record<string, unknown>;
    }
  }
}

export {};
