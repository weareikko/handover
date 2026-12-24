import fastify from 'fastify';

const app = fastify();
app.get('/', () => 'hello');
await app.listen({ port: Number(process.env.PORT), host: process.env.HOST });
