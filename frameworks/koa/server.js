import Koa from 'koa';

const app = new Koa();
app.use((context) => {
  context.body = 'hello';
});
app.listen(Number(process.env.PORT), process.env.HOST);
