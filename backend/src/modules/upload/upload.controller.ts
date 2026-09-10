import { Body, Controller, Delete, Get, Post, Query, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

// 仅允许列出的子目录（白名单，防止任意目录穿越）
const ALLOWED_SUBS = ['products'] as const;
type AllowedSub = typeof ALLOWED_SUBS[number];

/** 魔数嗅探：按文件真实字节头判断图片类型（不信客户端声明的 mime），非图片返回 null */
function sniffMime(buf: Buffer): string | null {
  const head = (off: number, len: number) => buf.subarray(off, off + len).toString('latin1');
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 6 && (head(0, 3) === 'GIF8')) return 'image/gif';
  if (buf.length >= 12 && head(0, 4) === 'RIFF' && head(8, 4) === 'WEBP') return 'image/webp';
  return null;
}

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};
const MAX_SIZE = 10 * 1024 * 1024; // 与 /uploads/token 保持一致

class UploadDto {
  @IsIn(ALLOWED_SUBS as unknown as string[]) sub: AllowedSub;
  @IsString() dataUrl: string;
  @IsOptional() @IsString() filename?: string;
}

class RemoveDto {
  @IsIn(ALLOWED_SUBS as unknown as string[]) sub: AllowedSub;
  @IsString() url: string;
}

@Controller('uploads')
export class UploadController {
  @UseGuards(JwtAuthGuard)
  @Post('token')
  token() {
    return { mode: 'local', endpoint: '/uploads/local', maxSize: MAX_SIZE };
  }

  // 列出已上传图片（白名单子目录）——仅管理员可用，避免泄露图片清单
  @UseGuards(JwtAuthGuard)
  @Get('list')
  list(@CurrentUser() u: any, @Query('sub') sub: string = 'products') {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (!ALLOWED_SUBS.includes(sub as AllowedSub)) {
      return { urls: [], sub, error: 'sub 必须是 products' };
    }
    const dir = path.join(process.cwd(), 'uploads', sub);
    if (!fs.existsSync(dir)) return { urls: [], sub };
    const files = fs
      .readdirSync(dir)
      .filter((f) => /\.(jpg|jpeg|png|webp|gif)$/i.test(f))
      .sort();
    const urls = files.map((f) => `/uploads/${sub}/${f}`);
    return { urls, sub, count: urls.length };
  }

  // 真·本地存图（接 base64 dataUrl）。后台 adminApi.uploadImage 调这里。
  @UseGuards(JwtAuthGuard)
  @Post('local')
  localUpload(@CurrentUser() u: any, @Body() dto: UploadDto) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    const { sub, dataUrl, filename } = dto;

    // 解析 "data:<mime>;base64,<payload>"
    const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(dataUrl);
    if (!m) throw new BizError(ErrorCode.VALIDATION_ERROR, 'dataUrl 格式错误（需为 data:<mime>;base64,...）');
    const mime = m[1].toLowerCase();
    const payload = m[2];
    if (!(ALLOWED_MIME as readonly string[]).includes(mime)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, `不支持的图片类型 ${mime}`);
    }

    const buf = Buffer.from(payload, 'base64');
    if (buf.length === 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '空文件');
    if (buf.length > MAX_SIZE) throw new BizError(ErrorCode.VALIDATION_ERROR, `文件超过 ${MAX_SIZE / 1024 / 1024}MB`);
    // 魔数校验：客户端声明的 mime 不可信（可把 HTML/脚本载荷伪装成 .jpg 存进同源 /uploads）
    const realMime = sniffMime(buf);
    if (!realMime) throw new BizError(ErrorCode.VALIDATION_ERROR, '文件内容不是合法图片（头部魔数不匹配）');

    // 随机文件名（防冲突 + 防猜测），扩展名按真实魔数决定
    const ext = EXT_BY_MIME[realMime] || '.bin';
    const safeName = (filename || 'img').replace(/[^\w.-]/g, '_').slice(0, 40);
    const random = crypto.randomBytes(8).toString('hex');
    const finalName = `${Date.now()}_${random}_${safeName}${ext}`;

    const dir = path.join(process.cwd(), 'uploads', sub);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, finalName), buf);

    return { url: `/uploads/${sub}/${finalName}`, size: buf.length, mime: realMime };
  }

  // 删图。后台 adminApi.removeImage 调这里。
  @UseGuards(JwtAuthGuard)
  @Delete('local')
  localRemove(@CurrentUser() u: any, @Body() dto: RemoveDto) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    const { sub, url } = dto;

    // url 必须以 /uploads/{sub}/ 开头（防止 ../ 等路径穿越 + 防止删错子目录）
    const prefix = `/uploads/${sub}/`;
    if (!url.startsWith(prefix)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, `url 必须以 ${prefix} 开头`);
    }
    const name = url.slice(prefix.length);
    if (name.includes('..') || name.includes('/') || name.includes('\\')) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, 'url 含非法字符');
    }
    const filePath = path.join(process.cwd(), 'uploads', sub, name);
    // 必须落在 uploads/{sub}/ 之内（最后一道防线）
    const expectedDir = path.resolve(path.join(process.cwd(), 'uploads', sub));
    if (!path.resolve(filePath).startsWith(expectedDir)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, 'url 越界');
    }
    if (!fs.existsSync(filePath)) {
      // 删不存在的文件算成功（幂等），但返回 ok=false 让前台知道
      return { ok: false, url, reason: '文件不存在' };
    }
    fs.unlinkSync(filePath);
    return { ok: true, url };
  }
}
