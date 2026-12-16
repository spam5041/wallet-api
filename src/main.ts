import 'dotenv/config';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const logger = new ConsoleLogger({ json: true });
const app = await NestFactory.create(AppModule, { logger });
app.enableShutdownHooks();
app.use(
  (
    _req: unknown,
    res: { setHeader: (key: string, value: string) => void },
    next: () => void,
  ) => {
    res.setHeader('X-Wallet-Instance', process.env.INSTANCE_ID ?? 'local');
    next();
  },
);
await app.listen(process.env.PORT ?? 3917, process.env.HOST ?? '127.0.0.1');
logger.log(await app.getUrl());
