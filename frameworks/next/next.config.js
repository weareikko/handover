// `next-standalone` in run.js builds the same app with STANDALONE=1.
module.exports = process.env.STANDALONE
  ? { output: 'standalone', outputFileTracingRoot: __dirname }
  : { outputFileTracingRoot: __dirname };
