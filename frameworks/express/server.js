import express from 'express';

express()
  .get('/', (request, response) => response.send('hello'))
  .listen(Number(process.env.PORT), process.env.HOST);
