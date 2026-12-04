#!/usr/bin/env node
import { main } from '../src/main.js';

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    // main 自己会处理预期内的错误；走到这里说明是未捕获的编程错误
    console.error(error && error.stack ? error.stack : String(error));
    process.exitCode = 1;
  });
