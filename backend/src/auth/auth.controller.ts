import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Logger,
  OnModuleInit,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { IsEmail, IsString, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin } from './admin-auth.guard';
import { hashPassword, signJwt, verifyPassword } from './crypto';
import { hasLegacy, normalizePermissions } from './permissions';

class LoginDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) password: string;
}

/**
 * عند أول تشغيل: إن لم يوجد أي مستخدم بكلمة مرور، نمنح أول مستخدم بصلاحية "*"
 * حساب دخول للوحة التحكم:  admin@pos.local / admin123  (غيّرها من صفحة الموظفين)
 */
@Injectable()
export class AdminBootstrap implements OnModuleInit {
  private readonly log = new Logger('AdminBootstrap');
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    // ترقية الأدوار القديمة (menu.manage، org.manage…) إلى الصلاحيات التفصيلية — مرة واحدة
    const roles = await this.prisma.role.findMany();
    for (const r of roles.filter((x) => hasLegacy(x.permissions))) {
      await this.prisma.role.update({ where: { id: r.id }, data: { permissions: normalizePermissions(r.permissions) } });
      this.log.log(`Role "${r.name}" permissions upgraded`);
    }

    const hasAdmin = await this.prisma.user.count({ where: { passwordHash: { not: null } } });
    if (hasAdmin) return;
    const owner = await this.prisma.user.findFirst({
      where: { role: { permissions: { has: '*' } } },
      orderBy: { createdAt: 'asc' },
    });
    if (!owner) return;
    await this.prisma.user.update({
      where: { id: owner.id },
      data: { email: owner.email ?? 'admin@pos.local', passwordHash: hashPassword('admin123') },
    });
    this.log.warn(`Dashboard login created: ${owner.email ?? 'admin@pos.local'} / admin123 (user: ${owner.name})`);
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto) {
    const user = await this.prisma.user.findFirst({
      where: { email: dto.email.toLowerCase(), isActive: true },
      include: { role: true, company: true },
    });
    if (!user || !verifyPassword(dto.password, user.passwordHash)) {
      throw new UnauthorizedException('البريد أو كلمة المرور غير صحيحة');
    }
    const permissions = normalizePermissions(user.role.permissions);
    const token = signJwt({ sub: user.id, companyId: user.companyId, permissions });
    return {
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role.name, permissions: normalizePermissions(user.role.permissions) },
      company: { id: user.company.id, name: user.company.name, logoUrl: user.company.logoUrl },
    };
  }

  @Get('me')
  @UseGuards(AdminAuthGuard)
  async me(@CurrentAdmin() admin: AdminContext) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: admin.userId },
      include: { role: true, company: true },
    });
    return {
      user: { id: user.id, name: user.name, email: user.email, role: user.role.name, permissions: normalizePermissions(user.role.permissions) },
      company: { id: user.company.id, name: user.company.name, logoUrl: user.company.logoUrl },
    };
  }
}
