import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { EmployeesModule } from './employees/employees.module';
import { TrucksModule } from './trucks/trucks.module';
import { PlatformsModule } from './platforms/platforms.module';
import { ImportsModule } from './imports/imports.module';
import { ToursModule } from './tours/tours.module';
import { ExpressDeliveriesModule } from './express-deliveries/express-deliveries.module';
import { WorkedDaysModule } from './worked-days/worked-days.module';
import { SettingsModule } from './settings/settings.module';
import { SystemConfigModule } from './system-config/system-config.module';
import { GoogleSheetsModule } from './google-sheets/google-sheets.module';
import { NotificationsModule } from './notifications/notifications.module';
import { CloudinaryModule } from './cloudinary/cloudinary.module';
import { NpsModule } from './nps/nps.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' }),
    CloudinaryModule,
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 20 }]),
    PrismaModule,
    AuthModule,
    EmployeesModule,
    TrucksModule,
    PlatformsModule,
    ImportsModule,
    ToursModule,
    ExpressDeliveriesModule,
    WorkedDaysModule,
    SettingsModule,
    SystemConfigModule,
    GoogleSheetsModule,
    NotificationsModule,
    NpsModule,
  ],
  controllers: [],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
