import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service.js';
@Controller()
export class HealthController {
  constructor(private readonly db: PrismaService) {}
  @Get('ready')
  async ready() {
    try {
      await this.db
        .$queryRaw`SELECT a.balance, a.reserved, m.amount FROM accounts a LEFT JOIN movements m ON a.id=m.account_id LIMIT 0`;
    } catch {
      throw new ServiceUnavailableException();
    }
    return { instance: process.env.INSTANCE_ID ?? 'local' };
  }
}
