import {
  Controller,
  Get,
  Put,
  Post,
  Body,
  UseGuards,
  Request,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators';
import { UserRole } from '../auth/dto/register.dto';
import { SettingsService } from './settings.service';
import { MailService } from '../notification/mail.service';
import { DocumentExpirySchedulerService } from '../trucks/document-expiry-scheduler.service';
import { UpsertGlobalPayRatesDto } from './dto/upsert-global-pay-rates.dto';
import { UpsertPlatformPayRatesDto } from './dto/upsert-platform-pay-rates.dto';
import { MailConfigDto } from './dto/mail-config.dto';
import { AnnouncementSendDto, AnnouncementTestDto } from './dto/announcement.dto';

@ApiTags('settings')
@ApiBearerAuth()
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly mailService: MailService,
    private readonly docExpiryScheduler: DocumentExpirySchedulerService,
  ) {}

  @Get('pay-rates')
  @ApiOperation({ summary: 'Get global default pay rates' })
  getGlobalPayRates() {
    return this.settingsService.getGlobalPayRates();
  }

  @Put('pay-rates')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DISPATCHER, UserRole.MANAGER)
  @ApiOperation({ summary: 'Update global default pay rates (admin only)' })
  upsertGlobalPayRates(@Body() dto: UpsertGlobalPayRatesDto, @Request() req: any) {
    return this.settingsService.upsertGlobalPayRates(dto.rates, req.user.id);
  }

  @Get('platform-pay-rates')
  @ApiOperation({ summary: 'Get platform-specific pay rates' })
  getPlatformPayRates() {
    return this.settingsService.getPlatformPayRates();
  }

  @Put('platform-pay-rates')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DISPATCHER, UserRole.MANAGER)
  @ApiOperation({ summary: 'Update platform-specific pay rates (admin only)' })
  upsertPlatformPayRates(@Body() dto: UpsertPlatformPayRatesDto, @Request() req: any) {
    return this.settingsService.upsertPlatformPayRates(dto.rates, req.user.id);
  }

  @Get('mail')
  @ApiOperation({ summary: 'Get mail configuration (password masked)' })
  getMailConfig() {
    return this.settingsService.getMailConfig();
  }

  @Post('mail')
  @ApiOperation({ summary: 'Save mail configuration' })
  saveMailConfig(@Body() dto: MailConfigDto) {
    return this.settingsService.saveMailConfig(dto);
  }

  @Get('mail/announce/nps')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Ranking announcement: subject, recipients and whether it was already sent',
  })
  async npsAnnouncementInfo() {
    const recipients = await this.settingsService.getAnnouncementRecipients();
    return {
      subject: this.mailService.npsAnnouncementSubject,
      recipients: recipients.length,
      sentAt: await this.settingsService.getAnnouncementSentAt(),
    };
  }

  @Post('mail/announce/nps/test')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Send the ranking announcement to one address, to check it' })
  async npsAnnouncementTest(@Body() dto: AnnouncementTestDto) {
    try {
      await this.mailService.sendNpsAnnouncement(dto.to, null);
      return { sent: true, to: dto.to };
    } catch (err) {
      throw new HttpException((err as Error).message, HttpStatus.BAD_GATEWAY);
    }
  }

  @Post('mail/announce/nps/send')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Send the ranking announcement to every active employee (once)' })
  async npsAnnouncementSend(@Body() dto: AnnouncementSendDto) {
    if (!dto.confirm) throw new HttpException('Confirmation requise', HttpStatus.BAD_REQUEST);
    if ((await this.settingsService.getAnnouncementSentAt()) && !dto.again) {
      throw new HttpException('Annonce déjà envoyée', HttpStatus.CONFLICT);
    }
    const recipients = await this.settingsService.getAnnouncementRecipients();
    const failed: string[] = [];
    let sent = 0;
    for (const r of recipients) {
      try {
        await this.mailService.sendNpsAnnouncement(r.email, r.firstName);
        sent++;
      } catch {
        failed.push(r.email);
      }
      // Resend allows a few requests per second: stay well under it.
      await new Promise((res) => setTimeout(res, 600));
    }
    if (sent > 0) await this.settingsService.markAnnouncementSent();
    return { sent, failed };
  }

  @Post('mail/test')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Send a test email via Resend to the configured test recipient' })
  async testMail(@Request() req: any) {
    try {
      // Get configured test recipient or fallback to current user's email
      const testRecipient = await this.settingsService.getTestRecipient();
      const recipient = testRecipient || req.user?.email;

      if (!recipient) {
        throw new Error('Aucune adresse email de test configurée');
      }

      await this.mailService.sendRaw({
        to: recipient,
        subject: 'TourneePro — Test Resend ✅',
        text: "La configuration email (Resend) fonctionne correctement. Cet email a été envoyé via l'API Resend.",
      });
      return { sent: true, to: recipient };
    } catch (err: any) {
      throw new HttpException(
        { sent: false, error: err.message ?? 'Erreur Resend' },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  @Post('trigger-doc-expiry-check')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DISPATCHER)
  @ApiOperation({
    summary: 'Manually trigger document expiry check (creates in-app notifications)',
  })
  async triggerDocExpiryCheck() {
    await this.docExpiryScheduler.checkExpiringDocuments();
    return { triggered: true };
  }
}
