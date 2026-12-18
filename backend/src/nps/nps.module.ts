import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { GoogleSheetsModule } from '../google-sheets/google-sheets.module';
import { NpsService } from './nps.service';
import { NpsScheduler } from './nps.scheduler';
import { NpsController } from './nps.controller';

@Module({
  imports: [PrismaModule, GoogleSheetsModule],
  controllers: [NpsController],
  providers: [NpsService, NpsScheduler],
})
export class NpsModule {}
