// Published host entry. The platform invokes this function for app routes.
import { handleRequest } from '../src/runtime.mjs';

export default function handler(req, res) {
  return handleRequest(req, res);
}
