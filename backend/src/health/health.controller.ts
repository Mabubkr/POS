import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check() {
    await this.prisma.$queryRaw`SELECT 1`;
    // commit: نسخة الكود المنشورة (Render يضبط RENDER_GIT_COMMIT) ليعرف فحص ما بعد النشر أن النشر الجديد صار حيًا
    return { status: 'ok', time: new Date().toISOString(), commit: process.env.RENDER_GIT_COMMIT ?? null };
  }
}
