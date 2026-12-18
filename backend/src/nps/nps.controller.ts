import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../auth/dto/register.dto';
import { NPS_PLATFORM_CODES, NpsPlatformCode, NpsService } from './nps.service';

class ImportNpsDto {
  @IsString()
  @IsIn(NPS_PLATFORM_CODES)
  platform!: NpsPlatformCode;
}

class NpsTeamQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}$/)
  month?: string;
}

class NpsSummaryQueryDto {
  @Matches(/^\d{4}-\d{2}$/)
  month!: string;
}

@ApiTags('nps')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.DISPATCHER)
@Controller('nps')
export class NpsController {
  constructor(private readonly nps: NpsService) {}

  @Get('team')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.DISPATCHER, UserRole.EMPLOYEE)
  @ApiOperation({
    summary: 'Month NPS + driver ranking, for every employee (no customer comments)',
  })
  team(@Req() req: { user: { id: string } }, @Query() q: NpsTeamQueryDto) {
    return this.nps.getTeamRanking(req.user.id, q.month);
  }

  @Get('me')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.DISPATCHER, UserRole.EMPLOYEE)
  @ApiOperation({ summary: "The logged-in driver's own ranking, avis and month's work" })
  me(@Req() req: { user: { id: string } }, @Query() q: NpsTeamQueryDto) {
    return this.nps.getMyStats(req.user.id, q.month);
  }

  @Get('driver/:employeeId')
  @ApiOperation({ summary: "A driver's tours of the month with delivered / absent counts" })
  driverWork(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() q: NpsSummaryQueryDto,
  ) {
    return this.nps.getDriverWork(employeeId, q.month);
  }

  @Get('summary')
  @ApiOperation({ summary: 'STP satisfaction for a month: Boulanger rankings + customer answers' })
  summary(@Query() q: NpsSummaryQueryDto) {
    return this.nps.getSummary(q.month);
  }

  @Post('sync')
  @ApiOperation({
    summary: 'Read the "NPS Prévisionnel" tabs and today\'s Monitoring Bringg sheets',
  })
  async sync() {
    const rankings = await this.nps.syncRankings();
    // Bringg not set up yet (no links) must not make the ranking refresh fail.
    const bringg = await this.nps.syncBringg().catch((e: unknown) => ({
      platforms: [],
      errors: [e instanceof Error ? e.message : String(e)],
    }));
    return { ...rankings, bringg };
  }

  @Post('bringg/sync')
  @ApiOperation({
    summary: 'Read the two Monitoring Bringg Google Sheets now (also runs every 30 min)',
  })
  syncBringg() {
    return this.nps.syncBringg();
  }

  @Post('import')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Import STP customer answers (monthly NPS .xlsx or "Mes réponses" PDF)',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 15 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ok = /\.(xlsx|pdf)$/i.test(file.originalname);
        cb(
          ok ? null : new BadRequestException('Seuls les fichiers .xlsx ou .pdf sont acceptés'),
          ok,
        );
      },
    }),
  )
  import(@UploadedFile() file: Express.Multer.File, @Body() dto: ImportNpsDto) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    return this.nps.importResponses(file, dto.platform);
  }

  @Post('bringg')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Import a daily "Monitoring Satis Bringg F164/F166" file (platform read from it)',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 15 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ok = /\.xlsx$/i.test(file.originalname);
        cb(ok ? null : new BadRequestException('Seuls les fichiers .xlsx sont acceptés'), ok);
      },
    }),
  )
  importBringg(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    return this.nps.importBringg(file);
  }
}
