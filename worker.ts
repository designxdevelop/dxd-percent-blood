import { handleApiRequest, type AuthEnv } from "./oauth";

export interface WorkerEnv extends AuthEnv {
  ASSETS: { fetch(input: Request | URL | string, init?: RequestInit): Promise<Response> };
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const api = await handleApiRequest(request, env);
    if (api) return api;
    return env.ASSETS.fetch(request);
  },
};
