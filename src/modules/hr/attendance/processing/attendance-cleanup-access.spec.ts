import { PERMISSIONS_KEY } from '../../../../common/decorators/permissions.decorator';
import { AttendanceProcessingController } from './attendance-processing.controller';

describe('cleanup administration access', () => {
  it.each([
    'getCleanupSettings',
    'updateCleanupSettings',
    'previewCleanup',
  ] as const)(
    'restricts %s to users with attendance processing update permission',
    (method) => {
      const handler = AttendanceProcessingController.prototype[method];
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
        'attendance_processing:update',
      ]);
    },
  );
});
