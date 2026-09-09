import { Module } from '@nestjs/common';
import { MaterialController } from './material.controller';
import { MaterialService } from './material.service';
import { MaterialWorker } from './material.worker';

@Module({
  controllers: [MaterialController],
  providers: [MaterialService, MaterialWorker],
  exports: [MaterialService],
})
export class MaterialModule {}
