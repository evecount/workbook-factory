// Handles /api/* on the published host. The shop page itself is static.
import { handleRequest } from '../src/runtime.mjs';

export default function handler(req, res) {
  return handleRequest(req, res);
}
