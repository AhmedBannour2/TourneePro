import { IsBoolean, IsEmail, IsOptional } from 'class-validator';

export class AnnouncementTestDto {
  @IsEmail()
  to!: string;
}

export class AnnouncementSendDto {
  @IsBoolean()
  confirm!: boolean;

  /** Send again even though it was already sent once. */
  @IsOptional()
  @IsBoolean()
  again?: boolean;
}
