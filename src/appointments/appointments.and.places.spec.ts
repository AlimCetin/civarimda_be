import { BadRequestException } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { PlacesService } from '../places/places.service';
import { AppointmentStatus } from '../entities/appointment.entity';

describe('Faz 5: Appointments Schedule/Notifications & Places Ratings', () => {
  describe('AppointmentsService Validation & Notification Unread Sync', () => {
    it('rejects invalid break intervals outside working hours in upsertSchedule', async () => {
      const userRepoMock: any = {
        findOne: jest.fn().mockResolvedValue({
          id: 'biz-1',
          isBusiness: true,
          businessName: 'Usta Kuaför',
        }),
      };

      const service = new AppointmentsService(
        {} as any,
        {} as any,
        {} as any,
        userRepoMock,
        {} as any,
        {} as any,
      );

      await expect(
        service.upsertSchedule('biz-1', {
          days: [
            {
              dayOfWeek: 1,
              isOpen: true,
              openTime: '09:00',
              closeTime: '18:00',
              breakStart: '17:30',
              breakEnd: '18:30', // Kapanıştan sonra!
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('invalidates target user Redis unread notification cache on status update', async () => {
      const appt = {
        id: 'appt-1',
        businessUserId: 'biz-1',
        customerId: 'cust-1',
        status: AppointmentStatus.PENDING,
      };
      const apptRepoMock: any = {
        findOne: jest.fn().mockResolvedValue(appt),
        save: jest.fn(async (a: any) => a),
      };
      const notifRepoMock: any = {
        create: jest.fn((d: any) => d),
        save: jest.fn(async (d: any) => d),
      };
      const redisMock: any = {
        del: jest.fn().mockResolvedValue(undefined),
      };

      const service = new AppointmentsService(
        {} as any,
        {} as any,
        apptRepoMock,
        {} as any,
        notifRepoMock,
        {} as any,
        redisMock,
      );

      await service.updateAppointmentStatus('biz-1', 'user', 'appt-1', {
        status: AppointmentStatus.CONFIRMED,
      });

      expect(notifRepoMock.save).toHaveBeenCalled();
      expect(redisMock.del).toHaveBeenCalledWith('notification:unread:cust-1');
    });
  });

  describe('PlacesService Atomic 1-5 Star Rating', () => {
    it('upserts user rating and recalculates averageRating & ratingCount atomically', async () => {
      const place: any = {
        id: 'place-1',
        name: 'Gizli Kanyon',
        averageRating: 0,
        ratingCount: 0,
      };

      const fakeManager: any = {
        findOne: jest.fn(async (entity: any) => {
          if (entity?.name === 'Place') return place;
          return null;
        }),
        create: jest.fn((_e: any, data: any) => data),
        save: jest.fn(async (_e: any, data: any) => data),
        createQueryBuilder: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getRawOne: jest.fn().mockResolvedValue({ avg: '4.5', cnt: '2' }),
        }),
      };

      const dataSourceMock: any = {
        transaction: jest.fn(async (cb: any) => cb(fakeManager)),
      };

      const service = new PlacesService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        dataSourceMock,
      );

      const res = await service.ratePlace('place-1', 'user-1', 5);
      expect(res).toEqual({ averageRating: 4.5, ratingCount: 2, userRating: 5 });
      expect(place.averageRating).toBe(4.5);
      expect(place.ratingCount).toBe(2);
    });
  });
});
