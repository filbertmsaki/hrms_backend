import { ChildEntity, Column, JoinColumn, ManyToOne } from 'typeorm';
import { Shift } from '../../shifts/entities/shift.entity';
import { ShiftAssignmentStatusEnum } from '../enums/shift-assignment-status.enum';
import { ShiftRotationGroup } from '../../shift-rotation-groups/entities/shift-rotation-group.entity';
import { WorkforceAssignmentRow } from '../../../shared/workforce-assignment-row.entity';

@ChildEntity('SHIFT_ASSIGNMENT')
export class ShiftAssignment extends WorkforceAssignmentRow {
  declare status: ShiftAssignmentStatusEnum;

  @Column({ name: 'shift_id', type: 'int' })
  shiftId: number;

  @Column({ name: 'rotation_group_id', type: 'int', nullable: true })
  rotationGroupId: number | null;

  @Column({ name: 'is_primary', type: 'boolean', default: false })
  isPrimary: boolean;

  @ManyToOne(() => Shift, (shift) => shift.assignments, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'shift_id' })
  shift: Shift;

  @ManyToOne(
    () => ShiftRotationGroup,
    (rotationGroup) => rotationGroup.assignments,
    {
      nullable: true,
      onDelete: 'SET NULL',
    },
  )
  @JoinColumn({ name: 'rotation_group_id' })
  rotationGroup: ShiftRotationGroup | null;
}
