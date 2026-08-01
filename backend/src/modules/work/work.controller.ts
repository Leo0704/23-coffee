import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { WorkService } from './work.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';

class WorkDto {
  @IsString() title: string;
  @IsOptional() @IsString() subtitle?: string;
  @IsOptional() @IsString() cover?: string;
  @IsOptional() images?: string[];
  @IsOptional() @IsString() story?: string;
  @IsOptional() tags?: string[];
  @IsOptional() @IsString() workDate?: string;
  @IsOptional() @IsInt() priceCents?: number;
  @IsOptional() @IsInt() productId?: number;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() isActive?: number;
}

@Controller()
export class WorkController {
  constructor(private work: WorkService) {}

  @Public()
  @Get('shops/:id/works')
  list(@Param('id', ParseIntPipe) id: number) {
    return this.work.list(id);
  }

  @Public()
  @Get('works/:id')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.work.detail(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('shops/:id/works')
  create(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: WorkDto) {
    return this.work.create(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('works/:id')
  update(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: Partial<WorkDto>) {
    return this.work.update(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('works/:id')
  remove(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.work.remove(u.id, id);
  }
}
