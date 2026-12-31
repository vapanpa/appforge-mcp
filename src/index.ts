#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

const server = createServer();
await server.connect(new StdioServerTransport());
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
