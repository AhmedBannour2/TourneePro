import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NpsService } from './nps.service';

/**
 * The "Monitoring Satis Bringg" sheets only show the current day: if nobody reads them, the day
 * is lost. So the server reads them by itself, every hour from 14:00 to 19:00 (Paris time).
 * Each read updates the same day, so reading more than once never creates duplicates.
 */
@Injectable()
export class NpsScheduler {
  private readonly logger = new Logger(NpsScheduler.name);
  private running = false;

  constructor(private readonly nps: NpsService) {}

  @Cron('0 14-19 * * *', { timeZone: 'Europe/Paris' })
  hourlyAfternoon() {
    return this.syncBringg();
  }

  private async syncBringg() {
    if (this.running) return;
    this.running = true;
    try {
      const res = await this.nps.syncBringg();
      if (res.platforms.length) {
        this.logger.log(
          `Bringg sync: ${res.platforms.map((p) => `${p.platform} ${p.date} ${p.ratings} notes`).join(', ')}`,
        );
      }
      for (const err of res.errors) this.logger.warn(`Bringg sync: ${err}`);
    } catch (e) {
      // Google not connected or no sheet configured: nothing to do until it's set up.
      this.logger.debug(`Bringg sync skipped: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.running = false;
    }
  }
}
