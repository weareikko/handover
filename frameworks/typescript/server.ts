import { createServer } from 'node:http';

// Node.js removes the types: this app has no build.
const port: number = Number(process.env.PORT);
createServer((_request, response) => response.end('hello')).listen(port, process.env.HOST);
