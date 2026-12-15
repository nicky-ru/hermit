import { next } from '@vercel/functions';
import { agentQuickstart } from '../api/src/agent-quickstart.js';
import {
  homepageFormat,
  markdownType,
  quickstartPath,
  skillPath,
} from './homepage-format.js';

export default function proxy(request: Request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();

  const path = new URL(request.url).pathname;
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  const format =
    path === quickstartPath || path === skillPath
      ? 'markdown'
      : homepageFormat(request.headers.get('Accept'));
  if (path === '/') headers.set('Vary', 'Accept');
  switch (format) {
    case 'markdown':
      headers.set('Content-Type', markdownType);
      return new Response(
        request.method === 'HEAD' ? null : agentQuickstart(),
        {
          headers,
        },
      );
    case 'html':
      return next({ headers });
    case 'unacceptable':
      headers.set('Content-Type', 'text/plain; charset=utf-8');
      return new Response(
        request.method === 'HEAD'
          ? null
          : 'Available formats: text/html, text/markdown',
        { status: 406, headers },
      );
  }
}
