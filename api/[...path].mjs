// Catch-all so published routes such as / and /success reach the same handler.
import { handleRequest } from '../src/runtime.mjs';

export default function handler(req, res) {
  return handleRequest(req, res);
}
