# Attendance and workforce scheduling database inventory

This catalog describes the PostgreSQL schema produced by the repository migrations in an isolated test database. It includes the attendance and scheduling tables and their immediate organizational, leave, device and payroll dependencies. The upgrade and migration strategy is in [the restructuring report](workforce-scheduling-restructure.md).

The inventory includes schema metadata and contains no employee or company records. The detailed catalog records the baseline before the configuration version cutover.

## Workforce migrations after the baseline

| Migration | Objects added or extended |
| --- | --- |
| 1799000025000 | `workforce_configuration_versions` holds the company, master type and ID, effective date, revision and configuration snapshot. Source triggers capture the previous baseline and subsequent revisions. |
| 1799000026000 | `shifts.working_intervals` stores sorted local minute intervals and checks their boundaries, overlap and consistency with the outer shift clock. |
| 1799000027000 | `workforce_schedule_overrides` holds published manual and roster history, including provenance, date range and revocation. Source triggers reject newly conflicting publications. |
| 1799000028000 | The durable job table has a partial uniqueness index for pending workforce change jobs and triggers on configuration, approved leave and duty, scoped assignments and overrides. |
| 1799000029000 | `workforce_groups`, `workforce_group_memberships` and `workforce_employee_organization_history` store effective memberships and organization facts. `workforce_employee_organization_on` resolves them for a work date. |
| 1799000030000 | `workforce_schedule_assignments` is the shared resolution view for scoped, direct shift and employee work schedule assignments. |
| 1799000031000 | `attendance_saturday_rotations` adds scope, weekdays, frequency and quota while preserving historical rotation IDs and employee swaps. |
| 1799000032000 | Durable recalculation triggers cover changes to direct assignments, employee work schedules, remote work and holiday records. |

## `access_organizations`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('access_organizations_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `department_id` | `int4` | yes |  |
| `parent_id` | `int4` | yes |  |
| `hikvision_org_index` | `varchar` | yes |  |
| `hikvision_group_no` | `varchar` | yes |  |
| `org_name` | `varchar` | no |  |
| `org_code` | `varchar` | yes |  |
| `description` | `text` | yes |  |
| `source` | `access_organizations_source_enum` | no | `'MANUAL'::access_organizations_source_enum` |
| `sync_status` | `access_organizations_sync_status_enum` | no | `'PENDING'::access_organizations_sync_status_enum` |
| `is_active` | `bool` | no | `true` |
| `last_synced_at` | `timestamp` | yes |  |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `deleted_at` | `timestamp` | yes |  |

### Constraints

- `FK_2c9e35df1c631de1cc96653fd66` `FOREIGN KEY (parent_id) REFERENCES access_organizations(id) ON DELETE SET NULL`
- `FK_ad5a2f6c88b7907610acc520f42` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_fa0407f024ead4e1080c1e9b0fc` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_91279ce7e4d512bacc77070bbbc` `PRIMARY KEY (id)`
- `UQ_access_organizations_company_org_name` `UNIQUE (company_id, org_name)`
- `access_organizations_company_id_not_null` `NOT NULL company_id`
- `access_organizations_created_at_not_null` `NOT NULL created_at`
- `access_organizations_id_not_null` `NOT NULL id`
- `access_organizations_is_active_not_null` `NOT NULL is_active`
- `access_organizations_org_name_not_null` `NOT NULL org_name`
- `access_organizations_source_not_null` `NOT NULL source`
- `access_organizations_sync_status_not_null` `NOT NULL sync_status`
- `access_organizations_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_access_organizations_branch_id` `CREATE INDEX "IDX_access_organizations_branch_id" ON public.access_organizations USING btree (branch_id)`
- `IDX_access_organizations_company_id` `CREATE INDEX "IDX_access_organizations_company_id" ON public.access_organizations USING btree (company_id)`
- `IDX_access_organizations_department_id` `CREATE INDEX "IDX_access_organizations_department_id" ON public.access_organizations USING btree (department_id)`
- `IDX_access_organizations_group_no` `CREATE INDEX "IDX_access_organizations_group_no" ON public.access_organizations USING btree (hikvision_group_no)`
- `IDX_access_organizations_org_index` `CREATE INDEX "IDX_access_organizations_org_index" ON public.access_organizations USING btree (hikvision_org_index)`
- `IDX_access_organizations_parent_id` `CREATE INDEX "IDX_access_organizations_parent_id" ON public.access_organizations USING btree (parent_id)`

## `attendance_business_trips`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_business_trips_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `start_date` | `date` | no |  |
| `end_date` | `date` | no |  |
| `reason` | `text` | yes |  |
| `status` | `varchar` | no | `'approved'::character varying` |
| `approved_by_company_user_id` | `int4` | yes |  |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `activity_type` | `varchar` | no | `'BUSINESS_TRIP'::character varying` |
| `location` | `varchar` | yes |  |
| `organizer` | `varchar` | yes |  |
| `field_start_at` | `timestamptz` | yes |  |
| `field_end_at` | `timestamptz` | yes |  |
| `field_managed` | `bool` | no | `false` |

### Constraints

- `FK_1e8e403e929d7ca0b004fdf629c` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_4030bd1a9b3fbd01b62cc63bc03` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_e04865ea0bfb60c3bfd37bfd570` `FOREIGN KEY (approved_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_cddb9a69319188c72d7709548ab` `PRIMARY KEY (id)`
- `attendance_business_trips_activity_type_not_null` `NOT NULL activity_type`
- `attendance_business_trips_company_id_not_null` `NOT NULL company_id`
- `attendance_business_trips_created_at_not_null` `NOT NULL created_at`
- `attendance_business_trips_employee_id_not_null` `NOT NULL employee_id`
- `attendance_business_trips_end_date_not_null` `NOT NULL end_date`
- `attendance_business_trips_field_managed_not_null` `NOT NULL field_managed`
- `attendance_business_trips_id_not_null` `NOT NULL id`
- `attendance_business_trips_start_date_not_null` `NOT NULL start_date`
- `attendance_business_trips_status_not_null` `NOT NULL status`
- `attendance_business_trips_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_business_trips_company_id` `CREATE INDEX "IDX_attendance_business_trips_company_id" ON public.attendance_business_trips USING btree (company_id)`
- `IDX_attendance_business_trips_date_range` `CREATE INDEX "IDX_attendance_business_trips_date_range" ON public.attendance_business_trips USING btree (start_date, end_date)`
- `IDX_attendance_business_trips_employee_id` `CREATE INDEX "IDX_attendance_business_trips_employee_id" ON public.attendance_business_trips USING btree (employee_id)`
- `IDX_attendance_business_trips_status` `CREATE INDEX "IDX_attendance_business_trips_status" ON public.attendance_business_trips USING btree (status)`

## `attendance_checkpoint_qr_token_uses`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_checkpoint_qr_token_uses_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `checkpoint_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `token_nonce_hash` | `varchar` | no |  |
| `expires_at` | `timestamptz` | no |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `FK_attendance_checkpoint_qr_token_use_checkpoint` `FOREIGN KEY (checkpoint_id) REFERENCES attendance_checkpoints(id) ON DELETE CASCADE`
- `FK_attendance_checkpoint_qr_token_use_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_attendance_checkpoint_qr_token_use_employee` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `PK_attendance_checkpoint_qr_token_uses_id` `PRIMARY KEY (id)`
- `attendance_checkpoint_qr_token_uses_checkpoint_id_not_null` `NOT NULL checkpoint_id`
- `attendance_checkpoint_qr_token_uses_company_id_not_null` `NOT NULL company_id`
- `attendance_checkpoint_qr_token_uses_created_at_not_null` `NOT NULL created_at`
- `attendance_checkpoint_qr_token_uses_employee_id_not_null` `NOT NULL employee_id`
- `attendance_checkpoint_qr_token_uses_expires_at_not_null` `NOT NULL expires_at`
- `attendance_checkpoint_qr_token_uses_id_not_null` `NOT NULL id`
- `attendance_checkpoint_qr_token_uses_token_nonce_hash_not_null` `NOT NULL token_nonce_hash`

### Additional indexes

- `IDX_attendance_checkpoint_qr_token_uses_expires_at` `CREATE INDEX "IDX_attendance_checkpoint_qr_token_uses_expires_at" ON public.attendance_checkpoint_qr_token_uses USING btree (expires_at)`
- `UQ_attendance_checkpoint_qr_token_use` `CREATE UNIQUE INDEX "UQ_attendance_checkpoint_qr_token_use" ON public.attendance_checkpoint_qr_token_uses USING btree (company_id, checkpoint_id, token_nonce_hash, employee_id)`

## `attendance_checkpoints`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_checkpoints_id_seq'::regclass)` |
| `policy_set_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `type` | `attendance_checkpoints_type_enum` | no |  |
| `device_id` | `int4` | yes |  |
| `geofence_id` | `int4` | yes |  |
| `wifi_network_id` | `int4` | yes |  |
| `is_required` | `bool` | no | `true` |
| `allow_override` | `bool` | no | `false` |
| `max_distance_meters` | `int4` | yes |  |
| `strict_mode` | `bool` | no | `false` |
| `status` | `attendance_checkpoints_status_enum` | no | `'ACTIVE'::attendance_checkpoints_status_enum` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_8ea01d856094e7488a75580ac1b` `FOREIGN KEY (policy_set_id) REFERENCES attendance_policies(id) ON DELETE CASCADE`
- `FK_b20e22eb0d2aba3637b9dce56b3` `FOREIGN KEY (wifi_network_id) REFERENCES attendance_wifi_networks(id) ON DELETE SET NULL`
- `FK_cb657132b304d648425d340125f` `FOREIGN KEY (geofence_id) REFERENCES attendance_geofences(id) ON DELETE SET NULL`
- `FK_f506648440b38a9496d3b691b5d` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE SET NULL`
- `PK_3c707c6b9804fa25f333b1957e3` `PRIMARY KEY (id)`
- `attendance_checkpoints_allow_override_not_null` `NOT NULL allow_override`
- `attendance_checkpoints_created_at_not_null` `NOT NULL created_at`
- `attendance_checkpoints_id_not_null` `NOT NULL id`
- `attendance_checkpoints_is_required_not_null` `NOT NULL is_required`
- `attendance_checkpoints_name_not_null` `NOT NULL name`
- `attendance_checkpoints_policy_set_id_not_null` `NOT NULL policy_set_id`
- `attendance_checkpoints_status_not_null` `NOT NULL status`
- `attendance_checkpoints_strict_mode_not_null` `NOT NULL strict_mode`
- `attendance_checkpoints_type_not_null` `NOT NULL type`
- `attendance_checkpoints_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_checkpoints_device_id` `CREATE INDEX "IDX_attendance_checkpoints_device_id" ON public.attendance_checkpoints USING btree (device_id)`
- `IDX_attendance_checkpoints_geofence_id` `CREATE INDEX "IDX_attendance_checkpoints_geofence_id" ON public.attendance_checkpoints USING btree (geofence_id)`
- `IDX_attendance_checkpoints_policy_set_id` `CREATE INDEX "IDX_attendance_checkpoints_policy_set_id" ON public.attendance_checkpoints USING btree (policy_set_id)`
- `IDX_attendance_checkpoints_policy_type` `CREATE INDEX "IDX_attendance_checkpoints_policy_type" ON public.attendance_checkpoints USING btree (policy_set_id, type)`
- `IDX_attendance_checkpoints_status` `CREATE INDEX "IDX_attendance_checkpoints_status" ON public.attendance_checkpoints USING btree (status)`
- `IDX_attendance_checkpoints_type` `CREATE INDEX "IDX_attendance_checkpoints_type" ON public.attendance_checkpoints USING btree (type)`
- `IDX_attendance_checkpoints_wifi_network_id` `CREATE INDEX "IDX_attendance_checkpoints_wifi_network_id" ON public.attendance_checkpoints USING btree (wifi_network_id)`
- `UQ_attendance_checkpoints_policy_name` `CREATE UNIQUE INDEX "UQ_attendance_checkpoints_policy_name" ON public.attendance_checkpoints USING btree (policy_set_id, name)`

## `attendance_correction_documents`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_correction_documents_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `request_id` | `int4` | no |  |
| `file_url` | `text` | no |  |
| `file_name` | `varchar` | no |  |
| `file_type` | `varchar` | no |  |
| `uploaded_by_company_user_id` | `int4` | yes |  |
| `uploaded_at` | `timestamp` | no | `now()` |

### Constraints

- `attendance_correction_documents_company_id_not_null` `NOT NULL company_id`
- `attendance_correction_documents_file_name_not_null` `NOT NULL file_name`
- `attendance_correction_documents_file_type_not_null` `NOT NULL file_type`
- `attendance_correction_documents_file_url_not_null` `NOT NULL file_url`
- `attendance_correction_documents_id_not_null` `NOT NULL id`
- `attendance_correction_documents_pkey` `PRIMARY KEY (id)`
- `attendance_correction_documents_request_id_fkey` `FOREIGN KEY (request_id) REFERENCES attendance_correction_requests(id) ON DELETE CASCADE`
- `attendance_correction_documents_request_id_not_null` `NOT NULL request_id`
- `attendance_correction_documents_uploaded_at_not_null` `NOT NULL uploaded_at`

### Additional indexes

- `IDX_attendance_correction_document_request` `CREATE INDEX "IDX_attendance_correction_document_request" ON public.attendance_correction_documents USING btree (company_id, request_id)`

## `attendance_correction_requests`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_correction_requests_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `attendance_date` | `date` | no |  |
| `request_type` | `varchar` | no |  |
| `requested_check_in_at` | `timestamp` | yes |  |
| `requested_check_out_at` | `timestamp` | yes |  |
| `requested_status` | `varchar` | yes |  |
| `reason` | `text` | yes |  |
| `status` | `varchar` | no | `'draft'::character varying` |
| `submitted_at` | `timestamp` | yes |  |
| `cancelled_at` | `timestamp` | yes |  |
| `reviewed_by_company_user_id` | `int4` | yes |  |
| `reviewed_at` | `timestamp` | yes |  |
| `review_comment` | `text` | yes |  |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `manager_reviewed_by_company_user_id` | `int4` | yes |  |
| `manager_reviewed_at` | `timestamp` | yes |  |
| `manager_review_comment` | `text` | yes |  |
| `original_snapshot` | `json` | yes |  |

### Constraints

- `PK_bc2c64345b6fec38bcf0d0f5e36` `PRIMARY KEY (id)`
- `attendance_correction_requests_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_correction_requests_company_id_not_null` `NOT NULL company_id`
- `attendance_correction_requests_created_at_not_null` `NOT NULL created_at`
- `attendance_correction_requests_employee_id_not_null` `NOT NULL employee_id`
- `attendance_correction_requests_id_not_null` `NOT NULL id`
- `attendance_correction_requests_request_type_not_null` `NOT NULL request_type`
- `attendance_correction_requests_status_not_null` `NOT NULL status`
- `attendance_correction_requests_updated_at_not_null` `NOT NULL updated_at`

## `attendance_daily_summaries`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_daily_summaries_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `employee_id` | `int4` | no |  |
| `attendance_date` | `date` | no |  |
| `schedule_source` | `varchar` | no |  |
| `shift_id` | `int4` | yes |  |
| `timetable_id` | `int4` | yes |  |
| `timezone` | `varchar` | no | `'UTC'::character varying` |
| `schedule_start_at` | `timestamp` | yes |  |
| `schedule_end_at` | `timestamp` | yes |  |
| `check_in_at` | `timestamp` | yes |  |
| `check_out_at` | `timestamp` | yes |  |
| `late_minutes` | `int4` | no | `0` |
| `early_departure_minutes` | `int4` | no | `0` |
| `work_minutes` | `int4` | no | `0` |
| `break_minutes` | `int4` | no | `0` |
| `overtime_minutes` | `int4` | no | `0` |
| `attendance_status` | `varchar` | no |  |
| `remarks` | `json` | yes |  |
| `flags` | `json` | yes |  |
| `source_first_raw_log_id` | `int4` | yes |  |
| `source_last_raw_log_id` | `int4` | yes |  |
| `calculation_version` | `int4` | no | `1` |
| `is_adjusted` | `bool` | no | `false` |
| `adjusted_by_company_user_id` | `int4` | yes |  |
| `adjusted_at` | `timestamp` | yes |  |
| `finalized_at` | `timestamp` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `primary_status` | `varchar` | yes |  |
| `punch_status` | `varchar` | yes |  |
| `arrival_status` | `varchar` | yes |  |
| `departure_status` | `varchar` | yes |  |
| `is_provisional` | `bool` | no | `false` |
| `leave_type_name` | `varchar` | yes |  |
| `schedule_snapshot` | `jsonb` | yes |  |

### Constraints

- `FK_1ba379cedfb95536d1d78fcc9c4` `FOREIGN KEY (source_last_raw_log_id) REFERENCES hikvision_attendance_logs(id) ON DELETE SET NULL`
- `FK_60ec354f1aefed11076e6e59788` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_830361853bd6f29dec0ba502826` `FOREIGN KEY (adjusted_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_978c623c3990dee02162c09537c` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_b77c0563e078d05c770659daac0` `FOREIGN KEY (source_first_raw_log_id) REFERENCES hikvision_attendance_logs(id) ON DELETE SET NULL`
- `FK_bb7c5c779e18b2a0c6cd6fa6eac` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `FK_ee26a45147ebf5f64abdbed747e` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE SET NULL`
- `FK_f31a8ab53cc84f36d076be39faf` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `PK_44986953cff8f616f88715a7b4e` `PRIMARY KEY (id)`
- `UQ_attendance_daily_summaries_company_employee_date` `UNIQUE (company_id, employee_id, attendance_date)`
- `attendance_daily_summaries_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_daily_summaries_attendance_status_not_null` `NOT NULL attendance_status`
- `attendance_daily_summaries_break_minutes_not_null` `NOT NULL break_minutes`
- `attendance_daily_summaries_calculation_version_not_null` `NOT NULL calculation_version`
- `attendance_daily_summaries_company_id_not_null` `NOT NULL company_id`
- `attendance_daily_summaries_created_at_not_null` `NOT NULL created_at`
- `attendance_daily_summaries_early_departure_minutes_not_null` `NOT NULL early_departure_minutes`
- `attendance_daily_summaries_employee_id_not_null` `NOT NULL employee_id`
- `attendance_daily_summaries_id_not_null` `NOT NULL id`
- `attendance_daily_summaries_is_adjusted_not_null` `NOT NULL is_adjusted`
- `attendance_daily_summaries_is_provisional_not_null` `NOT NULL is_provisional`
- `attendance_daily_summaries_late_minutes_not_null` `NOT NULL late_minutes`
- `attendance_daily_summaries_overtime_minutes_not_null` `NOT NULL overtime_minutes`
- `attendance_daily_summaries_schedule_source_not_null` `NOT NULL schedule_source`
- `attendance_daily_summaries_timezone_not_null` `NOT NULL timezone`
- `attendance_daily_summaries_updated_at_not_null` `NOT NULL updated_at`
- `attendance_daily_summaries_work_minutes_not_null` `NOT NULL work_minutes`
- `attendance_daily_summary_schedule_snapshot_object` `CHECK (jsonb_typeof(schedule_snapshot) = 'object'::text)`

### Additional indexes

- `IDX_attendance_daily_summaries_arrival_status` `CREATE INDEX "IDX_attendance_daily_summaries_arrival_status" ON public.attendance_daily_summaries USING btree (arrival_status)`
- `IDX_attendance_daily_summaries_attendance_date` `CREATE INDEX "IDX_attendance_daily_summaries_attendance_date" ON public.attendance_daily_summaries USING btree (attendance_date)`
- `IDX_attendance_daily_summaries_branch_id` `CREATE INDEX "IDX_attendance_daily_summaries_branch_id" ON public.attendance_daily_summaries USING btree (branch_id)`
- `IDX_attendance_daily_summaries_company_id` `CREATE INDEX "IDX_attendance_daily_summaries_company_id" ON public.attendance_daily_summaries USING btree (company_id)`
- `IDX_attendance_daily_summaries_departure_status` `CREATE INDEX "IDX_attendance_daily_summaries_departure_status" ON public.attendance_daily_summaries USING btree (departure_status)`
- `IDX_attendance_daily_summaries_employee_id` `CREATE INDEX "IDX_attendance_daily_summaries_employee_id" ON public.attendance_daily_summaries USING btree (employee_id)`
- `IDX_attendance_daily_summaries_primary_status` `CREATE INDEX "IDX_attendance_daily_summaries_primary_status" ON public.attendance_daily_summaries USING btree (primary_status)`
- `IDX_attendance_daily_summaries_punch_status` `CREATE INDEX "IDX_attendance_daily_summaries_punch_status" ON public.attendance_daily_summaries USING btree (punch_status)`
- `IDX_attendance_daily_summaries_status` `CREATE INDEX "IDX_attendance_daily_summaries_status" ON public.attendance_daily_summaries USING btree (attendance_status)`

### Triggers

- `attendance_summary_period_lock` `CREATE TRIGGER attendance_summary_period_lock BEFORE INSERT OR DELETE OR UPDATE ON attendance_daily_summaries FOR EACH ROW EXECUTE FUNCTION enforce_attendance_period_lock()`

## `attendance_daily_summary_adjustments`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_daily_summary_adjustments_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `summary_id` | `int4` | yes |  |
| `attendance_date` | `date` | no |  |
| `status_override` | `varchar` | yes |  |
| `check_in_at_override` | `timestamp` | yes |  |
| `check_out_at_override` | `timestamp` | yes |  |
| `break_minutes_override` | `int4` | yes |  |
| `work_minutes_override` | `int4` | yes |  |
| `late_minutes_override` | `int4` | yes |  |
| `early_departure_minutes_override` | `int4` | yes |  |
| `overtime_minutes_override` | `int4` | yes |  |
| `notes` | `text` | yes |  |
| `metadata` | `json` | yes |  |
| `is_active` | `bool` | no | `true` |
| `applied_by_company_user_id` | `int4` | yes |  |
| `applied_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_2103ba782e387954f9776a78a7b` `FOREIGN KEY (summary_id) REFERENCES attendance_daily_summaries(id) ON DELETE SET NULL`
- `FK_7e7b79da6f6658087b62aff05e0` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_82274c47c5039991086a16a353c` `FOREIGN KEY (applied_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_b4b8671b68aaed824963765636e` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_5f567b28deff8531e95d8a12101` `PRIMARY KEY (id)`
- `attendance_daily_summary_adjustments_applied_at_not_null` `NOT NULL applied_at`
- `attendance_daily_summary_adjustments_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_daily_summary_adjustments_company_id_not_null` `NOT NULL company_id`
- `attendance_daily_summary_adjustments_employee_id_not_null` `NOT NULL employee_id`
- `attendance_daily_summary_adjustments_id_not_null` `NOT NULL id`
- `attendance_daily_summary_adjustments_is_active_not_null` `NOT NULL is_active`

### Additional indexes

- `IDX_attendance_daily_summary_adjustments_attendance_date` `CREATE INDEX "IDX_attendance_daily_summary_adjustments_attendance_date" ON public.attendance_daily_summary_adjustments USING btree (attendance_date)`
- `IDX_attendance_daily_summary_adjustments_company_id` `CREATE INDEX "IDX_attendance_daily_summary_adjustments_company_id" ON public.attendance_daily_summary_adjustments USING btree (company_id)`
- `IDX_attendance_daily_summary_adjustments_employee_id` `CREATE INDEX "IDX_attendance_daily_summary_adjustments_employee_id" ON public.attendance_daily_summary_adjustments USING btree (employee_id)`
- `IDX_attendance_daily_summary_adjustments_is_active` `CREATE INDEX "IDX_attendance_daily_summary_adjustments_is_active" ON public.attendance_daily_summary_adjustments USING btree (is_active)`

### Triggers

- `attendance_adjustment_period_lock` `CREATE TRIGGER attendance_adjustment_period_lock BEFORE INSERT OR DELETE OR UPDATE ON attendance_daily_summary_adjustments FOR EACH ROW EXECUTE FUNCTION enforce_attendance_period_lock()`

## `attendance_data_retention_holds`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_data_retention_holds_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `category` | `varchar` | no |  |
| `record_id` | `int4` | no |  |
| `active` | `bool` | no | `true` |
| `reason` | `text` | no |  |
| `created_by_company_user_id` | `int4` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |
| `released_by_company_user_id` | `int4` | yes |  |
| `released_at` | `timestamptz` | yes |  |
| `release_reason` | `text` | yes |  |

### Constraints

- `FK_attendance_retention_hold_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_attendance_data_retention_holds` `PRIMARY KEY (id)`
- `attendance_data_retention_holds_active_not_null` `NOT NULL active`
- `attendance_data_retention_holds_category_not_null` `NOT NULL category`
- `attendance_data_retention_holds_company_id_not_null` `NOT NULL company_id`
- `attendance_data_retention_holds_created_at_not_null` `NOT NULL created_at`
- `attendance_data_retention_holds_id_not_null` `NOT NULL id`
- `attendance_data_retention_holds_reason_not_null` `NOT NULL reason`
- `attendance_data_retention_holds_record_id_not_null` `NOT NULL record_id`

### Additional indexes

- `IDX_attendance_retention_holds_company_category_record_active` `CREATE INDEX "IDX_attendance_retention_holds_company_category_record_active" ON public.attendance_data_retention_holds USING btree (company_id, category, record_id, active)`
- `UQ_attendance_retention_hold_active_record` `CREATE UNIQUE INDEX "UQ_attendance_retention_hold_active_record" ON public.attendance_data_retention_holds USING btree (company_id, category, record_id) WHERE (active = true)`

## `attendance_device_sync_logs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_device_sync_logs_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `device_id` | `int4` | yes |  |
| `sync_type` | `attendance_device_sync_logs_sync_type_enum` | no |  |
| `status` | `attendance_device_sync_logs_status_enum` | no |  |
| `started_at` | `timestamp` | no |  |
| `completed_at` | `timestamp` | yes |  |
| `records_received` | `int4` | no | `0` |
| `records_processed` | `int4` | no | `0` |
| `failed_records` | `int4` | no | `0` |
| `error_message` | `text` | yes |  |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_2387e8f40c6eff6ea7783edc8dc` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE SET NULL`
- `FK_d6ad50d8303b626932d4901fefb` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_b3992f6feecfa11704332bc4700` `PRIMARY KEY (id)`
- `attendance_device_sync_logs_company_id_not_null` `NOT NULL company_id`
- `attendance_device_sync_logs_created_at_not_null` `NOT NULL created_at`
- `attendance_device_sync_logs_failed_records_not_null` `NOT NULL failed_records`
- `attendance_device_sync_logs_id_not_null` `NOT NULL id`
- `attendance_device_sync_logs_records_processed_not_null` `NOT NULL records_processed`
- `attendance_device_sync_logs_records_received_not_null` `NOT NULL records_received`
- `attendance_device_sync_logs_started_at_not_null` `NOT NULL started_at`
- `attendance_device_sync_logs_status_not_null` `NOT NULL status`
- `attendance_device_sync_logs_sync_type_not_null` `NOT NULL sync_type`

### Additional indexes

- `IDX_attendance_device_sync_logs_company_device_started` `CREATE INDEX "IDX_attendance_device_sync_logs_company_device_started" ON public.attendance_device_sync_logs USING btree (company_id, device_id, started_at)`
- `IDX_attendance_device_sync_logs_company_id` `CREATE INDEX "IDX_attendance_device_sync_logs_company_id" ON public.attendance_device_sync_logs USING btree (company_id)`
- `IDX_attendance_device_sync_logs_device_id` `CREATE INDEX "IDX_attendance_device_sync_logs_device_id" ON public.attendance_device_sync_logs USING btree (device_id)`
- `IDX_attendance_device_sync_logs_started_at` `CREATE INDEX "IDX_attendance_device_sync_logs_started_at" ON public.attendance_device_sync_logs USING btree (started_at)`
- `IDX_attendance_device_sync_logs_status` `CREATE INDEX "IDX_attendance_device_sync_logs_status" ON public.attendance_device_sync_logs USING btree (status)`

## `attendance_devices`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_devices_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `device_name` | `varchar` | no |  |
| `device_code` | `varchar` | no |  |
| `device_serial_number` | `varchar` | yes |  |
| `device_model` | `varchar` | yes |  |
| `ip_address` | `varchar` | no |  |
| `port` | `int4` | yes |  |
| `protocol` | `varchar` | yes |  |
| `vendor_name` | `varchar` | yes |  |
| `integration_type` | `varchar` | no | `'generic'::character varying` |
| `auth_type` | `varchar` | no | `'none'::character varying` |
| `api_username` | `varchar` | no |  |
| `api_password` | `text` | no |  |
| `sync_mode` | `attendance_devices_sync_mode_enum` | no | `'PULL'::attendance_devices_sync_mode_enum` |
| `status` | `attendance_devices_status_enum` | no | `'INACTIVE'::attendance_devices_status_enum` |
| `last_sync_at` | `timestamp` | yes |  |
| `last_heartbeat_at` | `timestamp` | yes |  |
| `last_listener_at` | `timestamp` | yes |  |
| `firmware_version` | `varchar` | yes |  |
| `mac_address` | `varchar` | yes |  |
| `device_type` | `varchar` | yes |  |
| `timezone` | `varchar` | yes |  |
| `location_description` | `varchar` | yes |  |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `deleted_at` | `timestamp` | yes |  |

### Constraints

- `FK_2a22684ea23ecf30d273e63cfac` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_62e3556cab1ffa9cc228af957b4` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `PK_30d3dcb315a736f54fbcb19709f` `PRIMARY KEY (id)`
- `UQ_a7b2730ecbf6007a4f2fa413a20` `UNIQUE (device_code)`
- `attendance_devices_api_password_not_null` `NOT NULL api_password`
- `attendance_devices_api_username_not_null` `NOT NULL api_username`
- `attendance_devices_auth_type_not_null` `NOT NULL auth_type`
- `attendance_devices_company_id_not_null` `NOT NULL company_id`
- `attendance_devices_created_at_not_null` `NOT NULL created_at`
- `attendance_devices_device_code_not_null` `NOT NULL device_code`
- `attendance_devices_device_name_not_null` `NOT NULL device_name`
- `attendance_devices_id_not_null` `NOT NULL id`
- `attendance_devices_integration_type_not_null` `NOT NULL integration_type`
- `attendance_devices_ip_address_not_null` `NOT NULL ip_address`
- `attendance_devices_status_not_null` `NOT NULL status`
- `attendance_devices_sync_mode_not_null` `NOT NULL sync_mode`
- `attendance_devices_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_devices_branch_id` `CREATE INDEX "IDX_attendance_devices_branch_id" ON public.attendance_devices USING btree (branch_id)`
- `IDX_attendance_devices_company_id` `CREATE INDEX "IDX_attendance_devices_company_id" ON public.attendance_devices USING btree (company_id)`
- `IDX_attendance_devices_company_status` `CREATE INDEX "IDX_attendance_devices_company_status" ON public.attendance_devices USING btree (company_id, status)`
- `IDX_attendance_devices_device_code` `CREATE UNIQUE INDEX "IDX_attendance_devices_device_code" ON public.attendance_devices USING btree (device_code)`
- `IDX_attendance_devices_integration_type` `CREATE INDEX "IDX_attendance_devices_integration_type" ON public.attendance_devices USING btree (integration_type)`
- `IDX_attendance_devices_status` `CREATE INDEX "IDX_attendance_devices_status" ON public.attendance_devices USING btree (status)`
- `IDX_attendance_devices_vendor_name` `CREATE INDEX "IDX_attendance_devices_vendor_name" ON public.attendance_devices USING btree (vendor_name)`

## `attendance_geofences`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_geofences_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `name` | `varchar` | no |  |
| `description` | `text` | yes |  |
| `type` | `attendance_geofences_type_enum` | no | `'CIRCLE'::attendance_geofences_type_enum` |
| `latitude` | `numeric` | no |  |
| `longitude` | `numeric` | no |  |
| `radius_meters` | `int4` | no | `100` |
| `allowed_accuracy_meters` | `int4` | no | `50` |
| `strict_accuracy` | `bool` | no | `false` |
| `polygon_coordinates` | `json` | yes |  |
| `status` | `attendance_geofences_status_enum` | no | `'ACTIVE'::attendance_geofences_status_enum` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `deleted_at` | `timestamp` | yes |  |

### Constraints

- `FK_1fe14284aa35db60ca062a16cab` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_92d5c622dfe9f5eb1cff1649381` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `PK_748610880ba54e20c2e3187adb7` `PRIMARY KEY (id)`
- `attendance_geofences_allowed_accuracy_meters_not_null` `NOT NULL allowed_accuracy_meters`
- `attendance_geofences_company_id_not_null` `NOT NULL company_id`
- `attendance_geofences_created_at_not_null` `NOT NULL created_at`
- `attendance_geofences_id_not_null` `NOT NULL id`
- `attendance_geofences_latitude_not_null` `NOT NULL latitude`
- `attendance_geofences_longitude_not_null` `NOT NULL longitude`
- `attendance_geofences_name_not_null` `NOT NULL name`
- `attendance_geofences_radius_meters_not_null` `NOT NULL radius_meters`
- `attendance_geofences_status_not_null` `NOT NULL status`
- `attendance_geofences_strict_accuracy_not_null` `NOT NULL strict_accuracy`
- `attendance_geofences_type_not_null` `NOT NULL type`
- `attendance_geofences_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_geofences_branch_id` `CREATE INDEX "IDX_attendance_geofences_branch_id" ON public.attendance_geofences USING btree (branch_id)`
- `IDX_attendance_geofences_company_id` `CREATE INDEX "IDX_attendance_geofences_company_id" ON public.attendance_geofences USING btree (company_id)`
- `IDX_attendance_geofences_status` `CREATE INDEX "IDX_attendance_geofences_status" ON public.attendance_geofences USING btree (status)`
- `IDX_attendance_geofences_type` `CREATE INDEX "IDX_attendance_geofences_type" ON public.attendance_geofences USING btree (type)`
- `UQ_attendance_geofences_company_name` `CREATE UNIQUE INDEX "UQ_attendance_geofences_company_name" ON public.attendance_geofences USING btree (company_id, name)`

## `attendance_holidays`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_holidays_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `holiday_group_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `date` | `date` | no |  |
| `is_recurring` | `bool` | no | `false` |
| `type` | `attendance_holidays_type_enum` | no |  |
| `is_paid` | `bool` | no | `true` |
| `affects_overtime` | `bool` | no | `false` |
| `counts_as_working_day` | `bool` | no | `false` |
| `branch_id` | `int4` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `is_provisional` | `bool` | no | `false` |
| `import_country_code` | `varchar` | yes |  |

### Constraints

- `FK_6b0552732ccc0c6b63f832c7f5b` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_983b05d55206adc21da9b767290` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_fd729d7e11c4f005fe290466b31` `FOREIGN KEY (holiday_group_id) REFERENCES holiday_groups(id) ON DELETE CASCADE`
- `PK_150a3f675e532d8976ee1476d58` `PRIMARY KEY (id)`
- `attendance_holidays_affects_overtime_not_null` `NOT NULL affects_overtime`
- `attendance_holidays_check` `CHECK (import_country_code IS NULL OR branch_id IS NULL AND (import_country_code::text = ANY (ARRAY['TZ'::character varying, 'KE'::character varying, 'UG'::character varying]::text[])))`
- `attendance_holidays_company_id_not_null` `NOT NULL company_id`
- `attendance_holidays_counts_as_working_day_not_null` `NOT NULL counts_as_working_day`
- `attendance_holidays_created_at_not_null` `NOT NULL created_at`
- `attendance_holidays_date_not_null` `NOT NULL date`
- `attendance_holidays_holiday_group_id_not_null` `NOT NULL holiday_group_id`
- `attendance_holidays_id_not_null` `NOT NULL id`
- `attendance_holidays_is_paid_not_null` `NOT NULL is_paid`
- `attendance_holidays_is_provisional_not_null` `NOT NULL is_provisional`
- `attendance_holidays_is_recurring_not_null` `NOT NULL is_recurring`
- `attendance_holidays_name_not_null` `NOT NULL name`
- `attendance_holidays_type_not_null` `NOT NULL type`
- `attendance_holidays_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_holidays_branch_id` `CREATE INDEX "IDX_attendance_holidays_branch_id" ON public.attendance_holidays USING btree (branch_id)`
- `IDX_attendance_holidays_company_date_branch` `CREATE INDEX "IDX_attendance_holidays_company_date_branch" ON public.attendance_holidays USING btree (company_id, date, branch_id)`
- `IDX_attendance_holidays_company_id` `CREATE INDEX "IDX_attendance_holidays_company_id" ON public.attendance_holidays USING btree (company_id)`
- `IDX_attendance_holidays_date` `CREATE INDEX "IDX_attendance_holidays_date" ON public.attendance_holidays USING btree (date)`
- `IDX_attendance_holidays_holiday_group_id` `CREATE INDEX "IDX_attendance_holidays_holiday_group_id" ON public.attendance_holidays USING btree (holiday_group_id)`
- `IDX_attendance_holidays_type` `CREATE INDEX "IDX_attendance_holidays_type" ON public.attendance_holidays USING btree (type)`
- `UQ_holiday_branch_date` `CREATE UNIQUE INDEX "UQ_holiday_branch_date" ON public.attendance_holidays USING btree (holiday_group_id, branch_id, name, date) WHERE (branch_id IS NOT NULL)`
- `UQ_holiday_company_date` `CREATE UNIQUE INDEX "UQ_holiday_company_date" ON public.attendance_holidays USING btree (holiday_group_id, name, date) WHERE (branch_id IS NULL)`

## `attendance_location_access_logs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_location_access_logs_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `actor_company_user_id` | `int4` | no |  |
| `employee_id` | `int4` | yes |  |
| `access_type` | `varchar` | no |  |
| `record_id` | `int4` | yes |  |
| `record_count` | `int4` | no | `0` |
| `date_from` | `date` | yes |  |
| `date_to` | `date` | yes |  |
| `purpose` | `text` | no |  |
| `request_id` | `varchar` | yes |  |
| `ip_address` | `varchar` | yes |  |
| `user_agent` | `text` | yes |  |
| `accessed_at` | `timestamptz` | no | `now()` |

### Constraints

- `FK_attendance_location_access_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_attendance_location_access_logs` `PRIMARY KEY (id)`
- `attendance_location_access_logs_access_type_not_null` `NOT NULL access_type`
- `attendance_location_access_logs_accessed_at_not_null` `NOT NULL accessed_at`
- `attendance_location_access_logs_actor_company_user_id_not_null` `NOT NULL actor_company_user_id`
- `attendance_location_access_logs_company_id_not_null` `NOT NULL company_id`
- `attendance_location_access_logs_id_not_null` `NOT NULL id`
- `attendance_location_access_logs_purpose_not_null` `NOT NULL purpose`
- `attendance_location_access_logs_record_count_not_null` `NOT NULL record_count`

### Additional indexes

- `IDX_attendance_location_access_company_time` `CREATE INDEX "IDX_attendance_location_access_company_time" ON public.attendance_location_access_logs USING btree (company_id, accessed_at)`
- `IDX_attendance_location_access_employee_time` `CREATE INDEX "IDX_attendance_location_access_employee_time" ON public.attendance_location_access_logs USING btree (company_id, employee_id, accessed_at)`

## `attendance_mobile_device_registration_audits`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_mobile_device_registration_audits_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `registration_id` | `int4` | no |  |
| `device_identifier` | `varchar` | no |  |
| `action` | `varchar` | no |  |
| `previous_employee_id` | `int4` | yes |  |
| `employee_id` | `int4` | yes |  |
| `actor_company_user_id` | `int4` | yes |  |
| `reason` | `text` | yes |  |
| `device_info` | `jsonb` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `FK_attendance_mobile_device_audit_actor` `FOREIGN KEY (actor_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_attendance_mobile_device_audit_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_attendance_mobile_device_audit_employee` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_attendance_mobile_device_audit_previous_employee` `FOREIGN KEY (previous_employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_attendance_mobile_device_audit_registration` `FOREIGN KEY (registration_id) REFERENCES attendance_mobile_device_registrations(id) ON DELETE CASCADE`
- `PK_attendance_mobile_device_registration_audits` `PRIMARY KEY (id)`
- `attendance_mobile_device_registrati_device_identifier_not_null1` `NOT NULL device_identifier`
- `attendance_mobile_device_registration__registration_id_not_null` `NOT NULL registration_id`
- `attendance_mobile_device_registration_audit_company_id_not_null` `NOT NULL company_id`
- `attendance_mobile_device_registration_audit_created_at_not_null` `NOT NULL created_at`
- `attendance_mobile_device_registration_audits_action_not_null` `NOT NULL action`
- `attendance_mobile_device_registration_audits_id_not_null` `NOT NULL id`

### Additional indexes

- `IDX_attendance_mobile_device_audits_company_registration` `CREATE INDEX "IDX_attendance_mobile_device_audits_company_registration" ON public.attendance_mobile_device_registration_audits USING btree (company_id, registration_id, created_at)`

## `attendance_mobile_device_registrations`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_mobile_device_registrations_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | yes |  |
| `device_identifier` | `varchar` | no |  |
| `device_info` | `jsonb` | yes |  |
| `status` | `varchar` | no | `'ACTIVE'::character varying` |
| `first_seen_at` | `timestamptz` | no | `now()` |
| `last_seen_at` | `timestamptz` | no | `now()` |
| `last_employee_id` | `int4` | yes |  |
| `released_by_company_user_id` | `int4` | yes |  |
| `released_at` | `timestamptz` | yes |  |
| `release_reason` | `text` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_attendance_mobile_device_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_attendance_mobile_device_employee` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_attendance_mobile_device_reviewer` `FOREIGN KEY (released_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_attendance_mobile_device_registrations` `PRIMARY KEY (id)`
- `attendance_mobile_device_registratio_device_identifier_not_null` `NOT NULL device_identifier`
- `attendance_mobile_device_registrations_company_id_not_null` `NOT NULL company_id`
- `attendance_mobile_device_registrations_created_at_not_null` `NOT NULL created_at`
- `attendance_mobile_device_registrations_first_seen_at_not_null` `NOT NULL first_seen_at`
- `attendance_mobile_device_registrations_id_not_null` `NOT NULL id`
- `attendance_mobile_device_registrations_last_seen_at_not_null` `NOT NULL last_seen_at`
- `attendance_mobile_device_registrations_status_not_null` `NOT NULL status`
- `attendance_mobile_device_registrations_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_mobile_device_company_employee` `CREATE INDEX "IDX_attendance_mobile_device_company_employee" ON public.attendance_mobile_device_registrations USING btree (company_id, employee_id)`
- `UQ_attendance_mobile_device_company_identifier` `CREATE UNIQUE INDEX "UQ_attendance_mobile_device_company_identifier" ON public.attendance_mobile_device_registrations USING btree (company_id, device_identifier)`

## `attendance_mobile_punches`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_mobile_punches_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `employee_id` | `int4` | no |  |
| `policy_set_id` | `int4` | yes |  |
| `geofence_id` | `int4` | yes |  |
| `wifi_network_id` | `int4` | yes |  |
| `punch_type` | `attendance_mobile_punches_punch_type_enum` | no |  |
| `source` | `attendance_mobile_punches_source_enum` | no | `'MOBILE'::attendance_mobile_punches_source_enum` |
| `punch_time` | `timestamp` | no |  |
| `attendance_date` | `date` | no |  |
| `client_request_id` | `uuid` | no |  |
| `client_captured_at` | `timestamptz` | yes |  |
| `received_at` | `timestamptz` | no | `now()` |
| `latitude` | `numeric` | yes |  |
| `longitude` | `numeric` | yes |  |
| `accuracy_meters` | `numeric` | yes |  |
| `distance_from_geofence_meters` | `numeric` | yes |  |
| `wifi_ssid` | `varchar` | yes |  |
| `wifi_bssid` | `varchar` | yes |  |
| `ip_address` | `varchar` | yes |  |
| `user_agent` | `text` | yes |  |
| `device_identifier` | `varchar` | yes |  |
| `validation_status` | `attendance_mobile_punches_validation_status_enum` | no | `'REJECTED'::attendance_mobile_punches_validation_status_enum` |
| `validation_message` | `text` | yes |  |
| `geofence_validation_result` | `jsonb` | yes |  |
| `wifi_validation_result` | `jsonb` | yes |  |
| `is_override_requested` | `bool` | no | `false` |
| `override_reason` | `text` | yes |  |
| `override_reviewed_by` | `int4` | yes |  |
| `override_reviewed_at` | `timestamp` | yes |  |
| `override_review_note` | `text` | yes |  |
| `device_info` | `jsonb` | yes |  |
| `raw_payload` | `jsonb` | yes |  |
| `payload_hash` | `varchar` | no |  |
| `is_processed` | `bool` | no | `false` |
| `processed_event_id` | `int4` | yes |  |
| `processing_attempts` | `int4` | no | `0` |
| `last_processing_error` | `text` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `qr_validation_result` | `jsonb` | yes |  |
| `location_anonymized_at` | `timestamptz` | yes |  |

### Constraints

- `FK_46f0e9bdacd50d36221e0ff6177` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_477df3ac2888ba7ad2b91191bc2` `FOREIGN KEY (wifi_network_id) REFERENCES attendance_wifi_networks(id) ON DELETE SET NULL`
- `FK_72ed0fe3d0c91d7dcda3874ac4e` `FOREIGN KEY (geofence_id) REFERENCES attendance_geofences(id) ON DELETE SET NULL`
- `FK_7c0ab0e8c1011d770eaaf1be8ae` `FOREIGN KEY (override_reviewed_by) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_d166cd631dec2913cfaa762ef1a` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_d8b490b1e812176b892de43f2e5` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_db0f80bdfa9b64de6dd87e7d60f` `FOREIGN KEY (policy_set_id) REFERENCES attendance_policies(id) ON DELETE SET NULL`
- `PK_28867eeee1bcf8cceeef12ef1b7` `PRIMARY KEY (id)`
- `UQ_attendance_mobile_punch_client_request` `UNIQUE (company_id, employee_id, client_request_id)`
- `attendance_mobile_punches_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_mobile_punches_client_request_id_not_null` `NOT NULL client_request_id`
- `attendance_mobile_punches_company_id_not_null` `NOT NULL company_id`
- `attendance_mobile_punches_created_at_not_null` `NOT NULL created_at`
- `attendance_mobile_punches_employee_id_not_null` `NOT NULL employee_id`
- `attendance_mobile_punches_id_not_null` `NOT NULL id`
- `attendance_mobile_punches_is_override_requested_not_null` `NOT NULL is_override_requested`
- `attendance_mobile_punches_is_processed_not_null` `NOT NULL is_processed`
- `attendance_mobile_punches_payload_hash_not_null` `NOT NULL payload_hash`
- `attendance_mobile_punches_processing_attempts_not_null` `NOT NULL processing_attempts`
- `attendance_mobile_punches_punch_time_not_null` `NOT NULL punch_time`
- `attendance_mobile_punches_punch_type_not_null` `NOT NULL punch_type`
- `attendance_mobile_punches_received_at_not_null` `NOT NULL received_at`
- `attendance_mobile_punches_source_not_null` `NOT NULL source`
- `attendance_mobile_punches_updated_at_not_null` `NOT NULL updated_at`
- `attendance_mobile_punches_validation_status_not_null` `NOT NULL validation_status`

### Additional indexes

- `IDX_attendance_mobile_punches_attendance_date` `CREATE INDEX "IDX_attendance_mobile_punches_attendance_date" ON public.attendance_mobile_punches USING btree (attendance_date)`
- `IDX_attendance_mobile_punches_branch_id` `CREATE INDEX "IDX_attendance_mobile_punches_branch_id" ON public.attendance_mobile_punches USING btree (branch_id)`
- `IDX_attendance_mobile_punches_company_id` `CREATE INDEX "IDX_attendance_mobile_punches_company_id" ON public.attendance_mobile_punches USING btree (company_id)`
- `IDX_attendance_mobile_punches_employee_date` `CREATE INDEX "IDX_attendance_mobile_punches_employee_date" ON public.attendance_mobile_punches USING btree (employee_id, attendance_date)`
- `IDX_attendance_mobile_punches_employee_id` `CREATE INDEX "IDX_attendance_mobile_punches_employee_id" ON public.attendance_mobile_punches USING btree (employee_id)`
- `IDX_attendance_mobile_punches_geofence_id` `CREATE INDEX "IDX_attendance_mobile_punches_geofence_id" ON public.attendance_mobile_punches USING btree (geofence_id)`
- `IDX_attendance_mobile_punches_policy_set_id` `CREATE INDEX "IDX_attendance_mobile_punches_policy_set_id" ON public.attendance_mobile_punches USING btree (policy_set_id)`
- `IDX_attendance_mobile_punches_punch_time` `CREATE INDEX "IDX_attendance_mobile_punches_punch_time" ON public.attendance_mobile_punches USING btree (punch_time)`
- `IDX_attendance_mobile_punches_punch_type` `CREATE INDEX "IDX_attendance_mobile_punches_punch_type" ON public.attendance_mobile_punches USING btree (punch_type)`
- `IDX_attendance_mobile_punches_validation_status` `CREATE INDEX "IDX_attendance_mobile_punches_validation_status" ON public.attendance_mobile_punches USING btree (validation_status)`
- `IDX_attendance_mobile_punches_wifi_network_id` `CREATE INDEX "IDX_attendance_mobile_punches_wifi_network_id" ON public.attendance_mobile_punches USING btree (wifi_network_id)`

## `attendance_payroll_inputs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `attendance_period_id` | `int4` | no |  |
| `snapshot_version` | `int4` | no |  |
| `payroll_period_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `attendance_date` | `date` | no |  |
| `reference_data` | `jsonb` | no |  |
| `imported_by` | `int4` | no |  |
| `imported_at` | `timestamptz` | no | `now()` |

### Constraints

- `attendance_payroll_inputs_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_payroll_inputs_attendance_period_id_fkey` `FOREIGN KEY (attendance_period_id) REFERENCES attendance_periods(id) ON DELETE RESTRICT`
- `attendance_payroll_inputs_attendance_period_id_not_null` `NOT NULL attendance_period_id`
- `attendance_payroll_inputs_attendance_period_id_snapshot_ve_fkey` `FOREIGN KEY (attendance_period_id, snapshot_version, employee_id, attendance_date) REFERENCES attendance_period_snapshots(period_id, version, employee_id, attendance_date)`
- `attendance_payroll_inputs_employee_id_not_null` `NOT NULL employee_id`
- `attendance_payroll_inputs_imported_at_not_null` `NOT NULL imported_at`
- `attendance_payroll_inputs_imported_by_not_null` `NOT NULL imported_by`
- `attendance_payroll_inputs_payroll_period_id_fkey` `FOREIGN KEY (payroll_period_id) REFERENCES payroll_periods(id) ON DELETE RESTRICT`
- `attendance_payroll_inputs_payroll_period_id_not_null` `NOT NULL payroll_period_id`
- `attendance_payroll_inputs_pkey` `PRIMARY KEY (attendance_period_id, snapshot_version, payroll_period_id, employee_id, attendance_date)`
- `attendance_payroll_inputs_reference_data_not_null` `NOT NULL reference_data`
- `attendance_payroll_inputs_snapshot_version_not_null` `NOT NULL snapshot_version`

### Additional indexes

- `attendance_payroll_inputs_period` `CREATE INDEX attendance_payroll_inputs_period ON public.attendance_payroll_inputs USING btree (payroll_period_id, employee_id)`

## `attendance_period_actions`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no |  |
| `period_id` | `int4` | no |  |
| `actor_id` | `int4` | no |  |
| `action` | `varchar` | no |  |
| `summary_id` | `int4` | yes |  |
| `summary_updated_at` | `timestamp` | yes |  |
| `note` | `text` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `attendance_period_actions_action_not_null` `NOT NULL action`
- `attendance_period_actions_actor_id_not_null` `NOT NULL actor_id`
- `attendance_period_actions_created_at_not_null` `NOT NULL created_at`
- `attendance_period_actions_id_not_null` `NOT NULL id`
- `attendance_period_actions_period_id_fkey` `FOREIGN KEY (period_id) REFERENCES attendance_periods(id) ON DELETE CASCADE`
- `attendance_period_actions_period_id_not_null` `NOT NULL period_id`
- `attendance_period_actions_pkey` `PRIMARY KEY (id)`

### Additional indexes

- `attendance_period_actions_summary` `CREATE INDEX attendance_period_actions_summary ON public.attendance_period_actions USING btree (period_id, summary_id, summary_updated_at)`

## `attendance_period_snapshots`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `period_id` | `int4` | no |  |
| `version` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `attendance_date` | `date` | no |  |
| `result` | `jsonb` | no |  |

### Constraints

- `attendance_period_snapshots_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_period_snapshots_employee_id_not_null` `NOT NULL employee_id`
- `attendance_period_snapshots_period_id_fkey` `FOREIGN KEY (period_id) REFERENCES attendance_periods(id) ON DELETE CASCADE`
- `attendance_period_snapshots_period_id_not_null` `NOT NULL period_id`
- `attendance_period_snapshots_pkey` `PRIMARY KEY (period_id, version, employee_id, attendance_date)`
- `attendance_period_snapshots_result_not_null` `NOT NULL result`
- `attendance_period_snapshots_version_not_null` `NOT NULL version`

## `attendance_periods`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no |  |
| `company_id` | `int4` | no |  |
| `start_date` | `date` | no |  |
| `end_date` | `date` | no |  |
| `status` | `varchar` | no | `'OPEN'::character varying` |
| `snapshot_version` | `int4` | no | `0` |
| `approved_at` | `timestamptz` | yes |  |
| `approved_by` | `int4` | yes |  |
| `locked_at` | `timestamptz` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `attendance_periods_check` `CHECK (end_date >= start_date AND (end_date - start_date) < 62)`
- `attendance_periods_company_id_fkey` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `attendance_periods_company_id_not_null` `NOT NULL company_id`
- `attendance_periods_company_id_start_date_end_date_key` `UNIQUE (company_id, start_date, end_date)`
- `attendance_periods_created_at_not_null` `NOT NULL created_at`
- `attendance_periods_end_date_not_null` `NOT NULL end_date`
- `attendance_periods_id_not_null` `NOT NULL id`
- `attendance_periods_pkey` `PRIMARY KEY (id)`
- `attendance_periods_snapshot_version_not_null` `NOT NULL snapshot_version`
- `attendance_periods_start_date_not_null` `NOT NULL start_date`
- `attendance_periods_status_check` `CHECK (status::text = ANY (ARRAY['OPEN'::character varying, 'UNDER_REVIEW'::character varying, 'APPROVED'::character varying, 'LOCKED'::character varying, 'REOPENED'::character varying]::text[]))`
- `attendance_periods_status_not_null` `NOT NULL status`

## `attendance_policies`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_policies_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `is_active` | `bool` | no | `false` |
| `late_after_minutes` | `int4` | no | `10` |
| `half_day_after_minutes` | `int4` | no | `240` |
| `absent_after_minutes` | `int4` | no | `480` |
| `allow_early_checkin` | `bool` | no | `true` |
| `allow_late_checkout` | `bool` | no | `true` |
| `auto_absent_if_no_checkin` | `bool` | no | `true` |
| `requires_manager_approval_for_overtime` | `bool` | no | `false` |
| `overtime_start_after_minutes` | `int4` | no | `0` |
| `max_overtime_minutes_per_day` | `int4` | no | `0` |
| `max_overtime_minutes_per_month` | `int4` | no | `0` |
| `overtime_rate_multiplier` | `numeric` | no | `'1'::numeric` |
| `holiday_overtime_multiplier` | `numeric` | no | `'1'::numeric` |
| `weekend_overtime_multiplier` | `numeric` | no | `'1'::numeric` |
| `overtime_requires_approval` | `bool` | no | `false` |
| `overtime_auto_calculate` | `bool` | no | `true` |
| `rounding_mode` | `attendance_policies_rounding_mode_enum` | no | `'NEAREST'::attendance_policies_rounding_mode_enum` |
| `max_missing_punch_allowed` | `int4` | no | `0` |
| `weekend_days` | `varchar` | no | `'SAT,SUN'::character varying` |
| `auto_mark_weekend_as_off` | `bool` | no | `true` |
| `treat_weekend_as_absent_if_scheduled` | `bool` | no | `false` |
| `holiday_policy_mode` | `attendance_policies_holiday_policy_mode_enum` | no | `'OFF'::attendance_policies_holiday_policy_mode_enum` |
| `authentication_modes` | `varchar` | no | `'MOBILE_APP,WEB'::character varying` |
| `require_geo_fencing` | `bool` | no | `false` |
| `allow_multi_device_login` | `bool` | no | `false` |
| `auto_calculate_attendance` | `bool` | no | `true` |
| `calculation_time` | `time` | no | `'23:59:00'::time without time zone` |
| `grace_period_minutes` | `int4` | no | `10` |
| `consider_shift_roster` | `bool` | no | `true` |
| `ignore_missing_checkout_if_hours_valid` | `bool` | no | `true` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `allow_location_exception_override` | `bool` | no | `false` |
| `require_selfie_for_check_in` | `bool` | no | `false` |
| `require_selfie_for_check_out` | `bool` | no | `false` |
| `prevent_mobile_device_sharing` | `bool` | no | `false` |
| `allow_offline_punches` | `bool` | no | `false` |
| `offline_max_age_hours` | `int4` | no | `24` |
| `regularization_backdate_days` | `int4` | yes |  |
| `regularization_monthly_request_limit` | `int4` | yes |  |
| `regularization_reason_required` | `bool` | no | `false` |
| `regularization_evidence_required` | `bool` | no | `false` |
| `regularization_eligible_statuses` | `jsonb` | yes |  |

### Constraints

- `CHK_attendance_policy_offline_max_age` `CHECK (offline_max_age_hours >= 1 AND offline_max_age_hours <= 72)`
- `CHK_attendance_policy_regularization_backdate` `CHECK (regularization_backdate_days IS NULL OR regularization_backdate_days >= 0 AND regularization_backdate_days <= 365)`
- `CHK_attendance_policy_regularization_monthly_limit` `CHECK (regularization_monthly_request_limit IS NULL OR regularization_monthly_request_limit >= 1 AND regularization_monthly_request_limit <= 31)`
- `FK_4fa23c532e73a852bd8debfc251` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_c155505be852f824e85a2b2404f` `PRIMARY KEY (id)`
- `attendance_policies_absent_after_minutes_not_null` `NOT NULL absent_after_minutes`
- `attendance_policies_allow_early_checkin_not_null` `NOT NULL allow_early_checkin`
- `attendance_policies_allow_late_checkout_not_null` `NOT NULL allow_late_checkout`
- `attendance_policies_allow_location_exception_override_not_null` `NOT NULL allow_location_exception_override`
- `attendance_policies_allow_multi_device_login_not_null` `NOT NULL allow_multi_device_login`
- `attendance_policies_allow_offline_punches_not_null` `NOT NULL allow_offline_punches`
- `attendance_policies_authentication_modes_not_null` `NOT NULL authentication_modes`
- `attendance_policies_auto_absent_if_no_checkin_not_null` `NOT NULL auto_absent_if_no_checkin`
- `attendance_policies_auto_calculate_attendance_not_null` `NOT NULL auto_calculate_attendance`
- `attendance_policies_auto_mark_weekend_as_off_not_null` `NOT NULL auto_mark_weekend_as_off`
- `attendance_policies_calculation_time_not_null` `NOT NULL calculation_time`
- `attendance_policies_company_id_not_null` `NOT NULL company_id`
- `attendance_policies_consider_shift_roster_not_null` `NOT NULL consider_shift_roster`
- `attendance_policies_created_at_not_null` `NOT NULL created_at`
- `attendance_policies_grace_period_minutes_not_null` `NOT NULL grace_period_minutes`
- `attendance_policies_half_day_after_minutes_not_null` `NOT NULL half_day_after_minutes`
- `attendance_policies_holiday_overtime_multiplier_not_null` `NOT NULL holiday_overtime_multiplier`
- `attendance_policies_holiday_policy_mode_not_null` `NOT NULL holiday_policy_mode`
- `attendance_policies_id_not_null` `NOT NULL id`
- `attendance_policies_ignore_missing_checkout_if_hours_v_not_null` `NOT NULL ignore_missing_checkout_if_hours_valid`
- `attendance_policies_is_active_not_null` `NOT NULL is_active`
- `attendance_policies_late_after_minutes_not_null` `NOT NULL late_after_minutes`
- `attendance_policies_max_missing_punch_allowed_not_null` `NOT NULL max_missing_punch_allowed`
- `attendance_policies_max_overtime_minutes_per_day_not_null` `NOT NULL max_overtime_minutes_per_day`
- `attendance_policies_max_overtime_minutes_per_month_not_null` `NOT NULL max_overtime_minutes_per_month`
- `attendance_policies_name_not_null` `NOT NULL name`
- `attendance_policies_offline_max_age_hours_not_null` `NOT NULL offline_max_age_hours`
- `attendance_policies_overtime_auto_calculate_not_null` `NOT NULL overtime_auto_calculate`
- `attendance_policies_overtime_rate_multiplier_not_null` `NOT NULL overtime_rate_multiplier`
- `attendance_policies_overtime_requires_approval_not_null` `NOT NULL overtime_requires_approval`
- `attendance_policies_overtime_start_after_minutes_not_null` `NOT NULL overtime_start_after_minutes`
- `attendance_policies_prevent_mobile_device_sharing_not_null` `NOT NULL prevent_mobile_device_sharing`
- `attendance_policies_regularization_evidence_required_not_null` `NOT NULL regularization_evidence_required`
- `attendance_policies_regularization_reason_required_not_null` `NOT NULL regularization_reason_required`
- `attendance_policies_require_geo_fencing_not_null` `NOT NULL require_geo_fencing`
- `attendance_policies_require_selfie_for_check_in_not_null` `NOT NULL require_selfie_for_check_in`
- `attendance_policies_require_selfie_for_check_out_not_null` `NOT NULL require_selfie_for_check_out`
- `attendance_policies_requires_manager_approval_for_over_not_null` `NOT NULL requires_manager_approval_for_overtime`
- `attendance_policies_rounding_mode_not_null` `NOT NULL rounding_mode`
- `attendance_policies_treat_weekend_as_absent_if_schedul_not_null` `NOT NULL treat_weekend_as_absent_if_scheduled`
- `attendance_policies_updated_at_not_null` `NOT NULL updated_at`
- `attendance_policies_weekend_days_not_null` `NOT NULL weekend_days`
- `attendance_policies_weekend_overtime_multiplier_not_null` `NOT NULL weekend_overtime_multiplier`
- `attendance_policy_company_identity` `UNIQUE (company_id, id)`

### Additional indexes

- `IDX_attendance_policy_company` `CREATE INDEX "IDX_attendance_policy_company" ON public.attendance_policies USING btree (company_id)`
- `IDX_attendance_policy_company_active` `CREATE INDEX "IDX_attendance_policy_company_active" ON public.attendance_policies USING btree (company_id, is_active)`
- `UQ_attendance_policy_company_name` `CREATE UNIQUE INDEX "UQ_attendance_policy_company_name" ON public.attendance_policies USING btree (company_id, name)`

## `attendance_processed_events`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_processed_events_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `employee_id` | `int4` | yes |  |
| `employee_no` | `varchar` | no | `''::character varying` |
| `device_id` | `int4` | yes |  |
| `source` | `attendance_processed_events_source_enum` | no | `'HIKVISION'::attendance_processed_events_source_enum` |
| `source_id` | `int4` | no |  |
| `source_key` | `varchar` | no |  |
| `raw_log_id` | `int4` | yes |  |
| `mobile_punch_id` | `int4` | yes |  |
| `event_time` | `timestamp` | no |  |
| `attendance_date` | `date` | no |  |
| `direction` | `attendance_processed_events_direction_enum` | no | `'UNKNOWN'::attendance_processed_events_direction_enum` |
| `event_type` | `varchar` | yes |  |
| `verify_mode` | `varchar` | yes |  |
| `is_valid` | `bool` | no | `true` |
| `processing_status` | `varchar` | no | `'PROCESSED'::character varying` |
| `processing_reason` | `varchar` | yes |  |
| `raw_payload_snapshot` | `json` | yes |  |
| `payload_hash` | `varchar` | yes |  |
| `received_at` | `timestamptz` | no | `now()` |
| `processing_version` | `int4` | no | `1` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_15e43714eb32c2406832d7ffcfd` `FOREIGN KEY (mobile_punch_id) REFERENCES attendance_mobile_punches(id) ON DELETE SET NULL`
- `FK_242a0dca232c75800d09ba4ca19` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_5e83b704a1749da017b56c32e99` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_9f5adb5b2e91341690b66b0de1b` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_a48f8de7e1d15b7981422e2060e` `FOREIGN KEY (raw_log_id) REFERENCES hikvision_attendance_logs(id) ON DELETE SET NULL`
- `FK_d131e755d3e14353a8048039231` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE SET NULL`
- `PK_8b53e2d0e9e766bdac77fd4eb19` `PRIMARY KEY (id)`
- `UQ_fbe7246ee371bca36e045c73934` `UNIQUE (source_key)`
- `attendance_processed_events_attendance_date_not_null` `NOT NULL attendance_date`
- `attendance_processed_events_company_id_not_null` `NOT NULL company_id`
- `attendance_processed_events_created_at_not_null` `NOT NULL created_at`
- `attendance_processed_events_direction_not_null` `NOT NULL direction`
- `attendance_processed_events_employee_no_not_null` `NOT NULL employee_no`
- `attendance_processed_events_event_time_not_null` `NOT NULL event_time`
- `attendance_processed_events_id_not_null` `NOT NULL id`
- `attendance_processed_events_is_valid_not_null` `NOT NULL is_valid`
- `attendance_processed_events_processing_status_not_null` `NOT NULL processing_status`
- `attendance_processed_events_processing_version_not_null` `NOT NULL processing_version`
- `attendance_processed_events_received_at_not_null` `NOT NULL received_at`
- `attendance_processed_events_source_id_not_null` `NOT NULL source_id`
- `attendance_processed_events_source_key_not_null` `NOT NULL source_key`
- `attendance_processed_events_source_not_null` `NOT NULL source`
- `attendance_processed_events_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_processed_event_source` `CREATE INDEX "IDX_attendance_processed_event_source" ON public.attendance_processed_events USING btree (source, source_id)`
- `IDX_attendance_processed_events_attendance_date` `CREATE INDEX "IDX_attendance_processed_events_attendance_date" ON public.attendance_processed_events USING btree (attendance_date)`
- `IDX_attendance_processed_events_company_device_empno` `CREATE INDEX "IDX_attendance_processed_events_company_device_empno" ON public.attendance_processed_events USING btree (company_id, device_id, employee_no)`
- `IDX_attendance_processed_events_company_emp_date` `CREATE INDEX "IDX_attendance_processed_events_company_emp_date" ON public.attendance_processed_events USING btree (company_id, employee_id, attendance_date)`
- `IDX_attendance_processed_events_company_id` `CREATE INDEX "IDX_attendance_processed_events_company_id" ON public.attendance_processed_events USING btree (company_id)`
- `IDX_attendance_processed_events_device_id` `CREATE INDEX "IDX_attendance_processed_events_device_id" ON public.attendance_processed_events USING btree (device_id)`
- `IDX_attendance_processed_events_employee_id` `CREATE INDEX "IDX_attendance_processed_events_employee_id" ON public.attendance_processed_events USING btree (employee_id)`
- `IDX_attendance_processed_events_employee_no` `CREATE INDEX "IDX_attendance_processed_events_employee_no" ON public.attendance_processed_events USING btree (employee_no)`
- `IDX_attendance_processed_events_event_time` `CREATE INDEX "IDX_attendance_processed_events_event_time" ON public.attendance_processed_events USING btree (event_time)`
- `IDX_attendance_processed_events_unmatched` `CREATE INDEX "IDX_attendance_processed_events_unmatched" ON public.attendance_processed_events USING btree (company_id, event_time) WHERE (employee_id IS NULL)`
- `UQ_attendance_processed_event_source_key` `CREATE UNIQUE INDEX "UQ_attendance_processed_event_source_key" ON public.attendance_processed_events USING btree (source_key)`

## `attendance_processing_exceptions`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_processing_exceptions_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `employee_id` | `int4` | yes |  |
| `raw_log_id` | `int4` | yes |  |
| `processed_event_id` | `int4` | yes |  |
| `summary_id` | `int4` | yes |  |
| `device_id` | `int4` | yes |  |
| `employee_no` | `varchar` | no | `''::character varying` |
| `attendance_date` | `date` | yes |  |
| `exception_type` | `attendance_processing_exceptions_exception_type_enum` | no |  |
| `status` | `attendance_processing_exceptions_status_enum` | no | `'OPEN'::attendance_processing_exceptions_status_enum` |
| `message` | `varchar` | yes |  |
| `metadata` | `json` | yes |  |
| `is_system_generated` | `bool` | no | `true` |
| `resolved_by_company_user_id` | `int4` | yes |  |
| `resolved_at` | `timestamp` | yes |  |
| `resolution_note` | `text` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_0aa14c82543ffc2eef9cf812c1c` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_13a105874e7632edf415aefd25d` `FOREIGN KEY (raw_log_id) REFERENCES hikvision_attendance_logs(id) ON DELETE SET NULL`
- `FK_14a887abc2a5ce0fea9771cc264` `FOREIGN KEY (processed_event_id) REFERENCES attendance_processed_events(id) ON DELETE SET NULL`
- `FK_2a297d28eac577bac6debfd6723` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_3530d0640bbfc2557c8d06a9ffa` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_5e3488aa7feabde4c4d6b837e3f` `FOREIGN KEY (summary_id) REFERENCES attendance_daily_summaries(id) ON DELETE SET NULL`
- `FK_72a004fe7bead118b382e69b13c` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE SET NULL`
- `FK_b4084771457125bbb3e011b287b` `FOREIGN KEY (resolved_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_10b7891c4f364b633ec353fc2f9` `PRIMARY KEY (id)`
- `attendance_processing_exceptions_company_id_not_null` `NOT NULL company_id`
- `attendance_processing_exceptions_created_at_not_null` `NOT NULL created_at`
- `attendance_processing_exceptions_employee_no_not_null` `NOT NULL employee_no`
- `attendance_processing_exceptions_exception_type_not_null` `NOT NULL exception_type`
- `attendance_processing_exceptions_id_not_null` `NOT NULL id`
- `attendance_processing_exceptions_is_system_generated_not_null` `NOT NULL is_system_generated`
- `attendance_processing_exceptions_status_not_null` `NOT NULL status`
- `attendance_processing_exceptions_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_processing_exceptions_attendance_date` `CREATE INDEX "IDX_attendance_processing_exceptions_attendance_date" ON public.attendance_processing_exceptions USING btree (attendance_date)`
- `IDX_attendance_processing_exceptions_branch_id` `CREATE INDEX "IDX_attendance_processing_exceptions_branch_id" ON public.attendance_processing_exceptions USING btree (branch_id)`
- `IDX_attendance_processing_exceptions_company_created` `CREATE INDEX "IDX_attendance_processing_exceptions_company_created" ON public.attendance_processing_exceptions USING btree (company_id, created_at)`
- `IDX_attendance_processing_exceptions_company_date_status` `CREATE INDEX "IDX_attendance_processing_exceptions_company_date_status" ON public.attendance_processing_exceptions USING btree (company_id, attendance_date, status)`
- `IDX_attendance_processing_exceptions_company_id` `CREATE INDEX "IDX_attendance_processing_exceptions_company_id" ON public.attendance_processing_exceptions USING btree (company_id)`
- `IDX_attendance_processing_exceptions_device_id` `CREATE INDEX "IDX_attendance_processing_exceptions_device_id" ON public.attendance_processing_exceptions USING btree (device_id)`
- `IDX_attendance_processing_exceptions_employee_id` `CREATE INDEX "IDX_attendance_processing_exceptions_employee_id" ON public.attendance_processing_exceptions USING btree (employee_id)`
- `IDX_attendance_processing_exceptions_processed_event_id` `CREATE INDEX "IDX_attendance_processing_exceptions_processed_event_id" ON public.attendance_processing_exceptions USING btree (processed_event_id)`
- `IDX_attendance_processing_exceptions_raw_log_id` `CREATE INDEX "IDX_attendance_processing_exceptions_raw_log_id" ON public.attendance_processing_exceptions USING btree (raw_log_id)`
- `IDX_attendance_processing_exceptions_status` `CREATE INDEX "IDX_attendance_processing_exceptions_status" ON public.attendance_processing_exceptions USING btree (status)`
- `IDX_attendance_processing_exceptions_summary_id` `CREATE INDEX "IDX_attendance_processing_exceptions_summary_id" ON public.attendance_processing_exceptions USING btree (summary_id)`
- `IDX_attendance_processing_exceptions_type` `CREATE INDEX "IDX_attendance_processing_exceptions_type" ON public.attendance_processing_exceptions USING btree (exception_type)`

## `attendance_punch_imports`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no |  |
| `company_id` | `int4` | no |  |
| `file_name` | `varchar` | no |  |
| `file_hash` | `bpchar` | no |  |
| `imported_by` | `int4` | no |  |
| `imported_at` | `timestamptz` | no | `now()` |

### Constraints

- `attendance_punch_imports_company_id_file_hash_key` `UNIQUE (company_id, file_hash)`
- `attendance_punch_imports_company_id_fkey` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `attendance_punch_imports_company_id_not_null` `NOT NULL company_id`
- `attendance_punch_imports_file_hash_not_null` `NOT NULL file_hash`
- `attendance_punch_imports_file_name_not_null` `NOT NULL file_name`
- `attendance_punch_imports_id_not_null` `NOT NULL id`
- `attendance_punch_imports_imported_at_not_null` `NOT NULL imported_at`
- `attendance_punch_imports_imported_by_not_null` `NOT NULL imported_by`
- `attendance_punch_imports_pkey` `PRIMARY KEY (id)`

## `attendance_recalculation_jobs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_recalculation_jobs_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | yes |  |
| `date_from` | `date` | no |  |
| `date_to` | `date` | no |  |
| `reason` | `varchar` | yes |  |
| `status` | `attendance_recalculation_jobs_status_enum` | no | `'PENDING'::attendance_recalculation_jobs_status_enum` |
| `attempts` | `int4` | no | `0` |
| `last_error` | `text` | yes |  |
| `requested_by_company_user_id` | `int4` | yes |  |
| `metadata` | `json` | yes |  |
| `processed_at` | `timestamp` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_4604533df45675ee1decbd50ef4` `FOREIGN KEY (requested_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_a23d424ab76192b9415b0c785a4` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_f018272e6fa7824b033132bcf37` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `PK_1bc4edf874fb536851e8b95e8cc` `PRIMARY KEY (id)`
- `attendance_recalculation_jobs_attempts_not_null` `NOT NULL attempts`
- `attendance_recalculation_jobs_company_id_not_null` `NOT NULL company_id`
- `attendance_recalculation_jobs_created_at_not_null` `NOT NULL created_at`
- `attendance_recalculation_jobs_date_from_not_null` `NOT NULL date_from`
- `attendance_recalculation_jobs_date_to_not_null` `NOT NULL date_to`
- `attendance_recalculation_jobs_id_not_null` `NOT NULL id`
- `attendance_recalculation_jobs_status_not_null` `NOT NULL status`
- `attendance_recalculation_jobs_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_recalculation_jobs_company_id` `CREATE INDEX "IDX_attendance_recalculation_jobs_company_id" ON public.attendance_recalculation_jobs USING btree (company_id)`
- `IDX_attendance_recalculation_jobs_company_status_created` `CREATE INDEX "IDX_attendance_recalculation_jobs_company_status_created" ON public.attendance_recalculation_jobs USING btree (company_id, status, created_at)`
- `IDX_attendance_recalculation_jobs_employee_id` `CREATE INDEX "IDX_attendance_recalculation_jobs_employee_id" ON public.attendance_recalculation_jobs USING btree (employee_id)`
- `IDX_attendance_recalculation_jobs_status` `CREATE INDEX "IDX_attendance_recalculation_jobs_status" ON public.attendance_recalculation_jobs USING btree (status)`

## `attendance_retention_purge_approvals`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_retention_purge_approvals_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `category` | `varchar` | no |  |
| `retention_days` | `int4` | no |  |
| `status` | `varchar` | no | `'PENDING'::character varying` |
| `reason` | `text` | no |  |
| `requested_by_company_user_id` | `int4` | yes |  |
| `reviewed_by_company_user_id` | `int4` | yes |  |
| `review_note` | `text` | yes |  |
| `requested_at` | `timestamptz` | no | `now()` |
| `reviewed_at` | `timestamptz` | yes |  |
| `executed_at` | `timestamptz` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |
| `updated_at` | `timestamptz` | no | `now()` |

### Constraints

- `CHK_attendance_retention_approval_days` `CHECK (retention_days > 0)`
- `FK_attendance_retention_approval_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_attendance_retention_purge_approvals` `PRIMARY KEY (id)`
- `attendance_retention_purge_approvals_category_not_null` `NOT NULL category`
- `attendance_retention_purge_approvals_company_id_not_null` `NOT NULL company_id`
- `attendance_retention_purge_approvals_created_at_not_null` `NOT NULL created_at`
- `attendance_retention_purge_approvals_id_not_null` `NOT NULL id`
- `attendance_retention_purge_approvals_reason_not_null` `NOT NULL reason`
- `attendance_retention_purge_approvals_requested_at_not_null` `NOT NULL requested_at`
- `attendance_retention_purge_approvals_retention_days_not_null` `NOT NULL retention_days`
- `attendance_retention_purge_approvals_status_not_null` `NOT NULL status`
- `attendance_retention_purge_approvals_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_retention_purge_company_category_status` `CREATE INDEX "IDX_attendance_retention_purge_company_category_status" ON public.attendance_retention_purge_approvals USING btree (company_id, category, status)`

## `attendance_saturday_rotations`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no |  |
| `company_id` | `int4` | no |  |
| `department_id` | `int4` | no |  |
| `month` | `date` | no |  |
| `minimum_staff` | `int4` | no |  |
| `assignments` | `jsonb` | no |  |
| `published_by` | `int4` | no |  |
| `published_at` | `timestamptz` | no | `now()` |

### Constraints

- `attendance_saturday_rotations_assignments_not_null` `NOT NULL assignments`
- `attendance_saturday_rotations_company_id_department_id_mont_key` `UNIQUE (company_id, department_id, month)`
- `attendance_saturday_rotations_company_id_fkey` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `attendance_saturday_rotations_company_id_not_null` `NOT NULL company_id`
- `attendance_saturday_rotations_department_id_fkey` `FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT`
- `attendance_saturday_rotations_department_id_not_null` `NOT NULL department_id`
- `attendance_saturday_rotations_id_not_null` `NOT NULL id`
- `attendance_saturday_rotations_minimum_staff_check` `CHECK (minimum_staff >= 0)`
- `attendance_saturday_rotations_minimum_staff_not_null` `NOT NULL minimum_staff`
- `attendance_saturday_rotations_month_not_null` `NOT NULL month`
- `attendance_saturday_rotations_pkey` `PRIMARY KEY (id)`
- `attendance_saturday_rotations_published_at_not_null` `NOT NULL published_at`
- `attendance_saturday_rotations_published_by_not_null` `NOT NULL published_by`

## `attendance_schedule_audit_logs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_schedule_audit_logs_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `entity_type` | `varchar` | no |  |
| `entity_id` | `int4` | no |  |
| `action` | `varchar` | no |  |
| `actor_user_id` | `int4` | yes |  |
| `before_state` | `jsonb` | yes |  |
| `after_state` | `jsonb` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `FK_attendance_schedule_audit_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_attendance_schedule_audit_logs` `PRIMARY KEY (id)`
- `attendance_schedule_audit_logs_action_not_null` `NOT NULL action`
- `attendance_schedule_audit_logs_company_id_not_null` `NOT NULL company_id`
- `attendance_schedule_audit_logs_created_at_not_null` `NOT NULL created_at`
- `attendance_schedule_audit_logs_entity_id_not_null` `NOT NULL entity_id`
- `attendance_schedule_audit_logs_entity_type_not_null` `NOT NULL entity_type`
- `attendance_schedule_audit_logs_id_not_null` `NOT NULL id`

### Additional indexes

- `IDX_attendance_schedule_audit_company_entity` `CREATE INDEX "IDX_attendance_schedule_audit_company_entity" ON public.attendance_schedule_audit_logs USING btree (company_id, entity_type, entity_id)`

## `attendance_schedule_change_requests`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no |  |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `request_type` | `varchar` | no |  |
| `schedule_date` | `date` | no |  |
| `replacement_date` | `date` | yes |  |
| `shift_id` | `int4` | yes |  |
| `status` | `varchar` | no | `'PENDING'::character varying` |
| `reason` | `text` | no |  |
| `decision_note` | `text` | yes |  |
| `reviewed_by` | `int4` | yes |  |
| `reviewed_at` | `timestamptz` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `attendance_schedule_change_requests_check` `CHECK (request_type::text = 'SHIFT_CHANGE'::text AND shift_id IS NOT NULL AND replacement_date IS NULL OR request_type::text = 'SATURDAY_SWAP'::text AND replacement_date IS NOT NULL AND shift_id IS NULL)`
- `attendance_schedule_change_requests_company_id_fkey` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `attendance_schedule_change_requests_company_id_not_null` `NOT NULL company_id`
- `attendance_schedule_change_requests_created_at_not_null` `NOT NULL created_at`
- `attendance_schedule_change_requests_employee_id_fkey` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `attendance_schedule_change_requests_employee_id_not_null` `NOT NULL employee_id`
- `attendance_schedule_change_requests_id_not_null` `NOT NULL id`
- `attendance_schedule_change_requests_pkey` `PRIMARY KEY (id)`
- `attendance_schedule_change_requests_reason_not_null` `NOT NULL reason`
- `attendance_schedule_change_requests_request_type_check` `CHECK (request_type::text = ANY (ARRAY['SHIFT_CHANGE'::character varying, 'SATURDAY_SWAP'::character varying]::text[]))`
- `attendance_schedule_change_requests_request_type_not_null` `NOT NULL request_type`
- `attendance_schedule_change_requests_schedule_date_not_null` `NOT NULL schedule_date`
- `attendance_schedule_change_requests_shift_id_fkey` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE RESTRICT`
- `attendance_schedule_change_requests_status_check` `CHECK (status::text = ANY (ARRAY['PENDING'::character varying, 'APPROVED'::character varying, 'REJECTED'::character varying, 'CANCELLED'::character varying]::text[]))`
- `attendance_schedule_change_requests_status_not_null` `NOT NULL status`

### Additional indexes

- `attendance_schedule_change_pending` `CREATE UNIQUE INDEX attendance_schedule_change_pending ON public.attendance_schedule_change_requests USING btree (company_id, employee_id, schedule_date) WHERE ((status)::text = 'PENDING'::text)`

## `attendance_scope_assignments`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no |  |
| `company_id` | `int4` | no |  |
| `scope_type` | `varchar` | no |  |
| `scope_id` | `int4` | no |  |
| `shift_id` | `int4` | yes |  |
| `policy_id` | `int4` | yes |  |
| `working_days` | `_int4` | no | `'{1,2,3,4,5}'::integer[]` |
| `effective_from` | `date` | no |  |
| `effective_to` | `date` | yes |  |
| `assigned_by` | `int4` | no |  |
| `reason` | `text` | no |  |
| `created_at` | `timestamptz` | no | `now()` |
| `timetable_id` | `int4` | yes |  |

### Constraints

- `assignment_policy_company` `FOREIGN KEY (company_id, policy_id) REFERENCES attendance_policies(company_id, id)`
- `assignment_policy_dates_exclusive` `EXCLUDE USING gist (company_id WITH =, scope_type WITH =, scope_id WITH =, daterange(effective_from, effective_to, '[]'::text) WITH &&) WHERE (policy_id IS NOT NULL)`
- `assignment_schedule_company` `FOREIGN KEY (company_id, timetable_id) REFERENCES timetables(company_id, id)`
- `assignment_schedule_dates_exclusive` `EXCLUDE USING gist (company_id WITH =, scope_type WITH =, scope_id WITH =, daterange(effective_from, effective_to, '[]'::text) WITH &&) WHERE (shift_id IS NOT NULL OR timetable_id IS NOT NULL)`
- `assignment_shift_company` `FOREIGN KEY (company_id, shift_id) REFERENCES shifts(company_id, id)`
- `attendance_scope_assignments_assigned_by_not_null` `NOT NULL assigned_by`
- `attendance_scope_assignments_check1` `CHECK (effective_to IS NULL OR effective_to >= effective_from)`
- `attendance_scope_assignments_check2` `CHECK (scope_type::text = 'COMPANY'::text AND scope_id = 0 OR scope_type::text <> 'COMPANY'::text AND scope_id > 0)`
- `attendance_scope_assignments_company_id_fkey` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `attendance_scope_assignments_company_id_not_null` `NOT NULL company_id`
- `attendance_scope_assignments_created_at_not_null` `NOT NULL created_at`
- `attendance_scope_assignments_effective_from_not_null` `NOT NULL effective_from`
- `attendance_scope_assignments_id_not_null` `NOT NULL id`
- `attendance_scope_assignments_pkey` `PRIMARY KEY (id)`
- `attendance_scope_assignments_policy_id_fkey` `FOREIGN KEY (policy_id) REFERENCES attendance_policies(id) ON DELETE RESTRICT`
- `attendance_scope_assignments_reason_not_null` `NOT NULL reason`
- `attendance_scope_assignments_scope_id_not_null` `NOT NULL scope_id`
- `attendance_scope_assignments_scope_type_check` `CHECK (scope_type::text = ANY (ARRAY['COMPANY'::character varying, 'BRANCH'::character varying, 'DEPARTMENT'::character varying, 'GROUP'::character varying, 'EMPLOYEE'::character varying]::text[]))`
- `attendance_scope_assignments_scope_type_not_null` `NOT NULL scope_type`
- `attendance_scope_assignments_shift_id_fkey` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE RESTRICT`
- `attendance_scope_assignments_timetable_id_fkey` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE RESTRICT`
- `attendance_scope_assignments_working_days_not_null` `NOT NULL working_days`
- `attendance_scope_configuration` `CHECK ((shift_id IS NOT NULL OR policy_id IS NOT NULL OR timetable_id IS NOT NULL) AND (shift_id IS NULL OR timetable_id IS NULL))`

### Additional indexes

- `attendance_scope_assignments_lookup` `CREATE INDEX attendance_scope_assignments_lookup ON public.attendance_scope_assignments USING btree (company_id, scope_type, scope_id, effective_from, effective_to)`

## `attendance_wifi_networks`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_wifi_networks_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `name` | `varchar` | no |  |
| `description` | `text` | yes |  |
| `ssid` | `varchar` | no |  |
| `bssid` | `varchar` | yes |  |
| `allowed_ip_cidrs` | `json` | yes |  |
| `security_type` | `attendance_wifi_networks_security_type_enum` | no | `'UNKNOWN'::attendance_wifi_networks_security_type_enum` |
| `require_ssid_match` | `bool` | no | `true` |
| `require_bssid_match` | `bool` | no | `false` |
| `require_ip_match` | `bool` | no | `false` |
| `allow_mobile_attendance` | `bool` | no | `true` |
| `metadata` | `json` | yes |  |
| `status` | `attendance_wifi_networks_status_enum` | no | `'ACTIVE'::attendance_wifi_networks_status_enum` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `deleted_at` | `timestamp` | yes |  |

### Constraints

- `FK_46c6f879ed2a6bd9d43ff4f93af` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_4b3c1cc42bf20122424d1f984b2` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_123602ee2ed10b43c55c57d319e` `PRIMARY KEY (id)`
- `attendance_wifi_networks_allow_mobile_attendance_not_null` `NOT NULL allow_mobile_attendance`
- `attendance_wifi_networks_company_id_not_null` `NOT NULL company_id`
- `attendance_wifi_networks_created_at_not_null` `NOT NULL created_at`
- `attendance_wifi_networks_id_not_null` `NOT NULL id`
- `attendance_wifi_networks_name_not_null` `NOT NULL name`
- `attendance_wifi_networks_require_bssid_match_not_null` `NOT NULL require_bssid_match`
- `attendance_wifi_networks_require_ip_match_not_null` `NOT NULL require_ip_match`
- `attendance_wifi_networks_require_ssid_match_not_null` `NOT NULL require_ssid_match`
- `attendance_wifi_networks_security_type_not_null` `NOT NULL security_type`
- `attendance_wifi_networks_ssid_not_null` `NOT NULL ssid`
- `attendance_wifi_networks_status_not_null` `NOT NULL status`
- `attendance_wifi_networks_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_wifi_networks_branch_id` `CREATE INDEX "IDX_attendance_wifi_networks_branch_id" ON public.attendance_wifi_networks USING btree (branch_id)`
- `IDX_attendance_wifi_networks_bssid` `CREATE INDEX "IDX_attendance_wifi_networks_bssid" ON public.attendance_wifi_networks USING btree (bssid)`
- `IDX_attendance_wifi_networks_company_id` `CREATE INDEX "IDX_attendance_wifi_networks_company_id" ON public.attendance_wifi_networks USING btree (company_id)`
- `IDX_attendance_wifi_networks_ssid` `CREATE INDEX "IDX_attendance_wifi_networks_ssid" ON public.attendance_wifi_networks USING btree (ssid)`
- `IDX_attendance_wifi_networks_status` `CREATE INDEX "IDX_attendance_wifi_networks_status" ON public.attendance_wifi_networks USING btree (status)`
- `UQ_attendance_wifi_networks_company_ssid_bssid` `CREATE UNIQUE INDEX "UQ_attendance_wifi_networks_company_ssid_bssid" ON public.attendance_wifi_networks USING btree (company_id, ssid, bssid)`

## `attendance_work_from_home_requests`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('attendance_work_from_home_requests_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `start_date` | `date` | no |  |
| `end_date` | `date` | no |  |
| `reason` | `text` | no |  |
| `status` | `attendance_work_from_home_requests_status_enum` | no | `'PENDING'::attendance_work_from_home_requests_status_enum` |
| `reviewed_by_company_user_id` | `int4` | yes |  |
| `reviewed_at` | `timestamptz` | yes |  |
| `review_comment` | `text` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |
| `updated_at` | `timestamptz` | no | `now()` |

### Constraints

- `CHK_attendance_wfh_date_range` `CHECK (end_date >= start_date)`
- `FK_attendance_wfh_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_attendance_wfh_employee` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_attendance_wfh_reviewer` `FOREIGN KEY (reviewed_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_attendance_work_from_home_requests` `PRIMARY KEY (id)`
- `attendance_work_from_home_requests_company_id_not_null` `NOT NULL company_id`
- `attendance_work_from_home_requests_created_at_not_null` `NOT NULL created_at`
- `attendance_work_from_home_requests_employee_id_not_null` `NOT NULL employee_id`
- `attendance_work_from_home_requests_end_date_not_null` `NOT NULL end_date`
- `attendance_work_from_home_requests_id_not_null` `NOT NULL id`
- `attendance_work_from_home_requests_reason_not_null` `NOT NULL reason`
- `attendance_work_from_home_requests_start_date_not_null` `NOT NULL start_date`
- `attendance_work_from_home_requests_status_not_null` `NOT NULL status`
- `attendance_work_from_home_requests_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_attendance_wfh_company_employee_dates` `CREATE INDEX "IDX_attendance_wfh_company_employee_dates" ON public.attendance_work_from_home_requests USING btree (company_id, employee_id, start_date, end_date)`
- `IDX_attendance_wfh_company_status` `CREATE INDEX "IDX_attendance_wfh_company_status" ON public.attendance_work_from_home_requests USING btree (company_id, status)`

## `branches`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('branches_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `code` | `varchar` | yes |  |
| `country` | `varchar` | yes |  |
| `city` | `varchar` | yes |  |
| `address` | `text` | yes |  |
| `status` | `varchar` | no | `'active'::character varying` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `statutory_jurisdiction_code` | `varchar` | yes |  |

### Constraints

- `FK_5973f79e64a27c506b07cd84b29` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_7f37d3b42defea97f1df0d19535` `PRIMARY KEY (id)`
- `UQ_branch_code_company` `UNIQUE (company_id, code)`
- `branches_company_id_not_null` `NOT NULL company_id`
- `branches_created_at_not_null` `NOT NULL created_at`
- `branches_id_not_null` `NOT NULL id`
- `branches_name_not_null` `NOT NULL name`
- `branches_status_not_null` `NOT NULL status`
- `branches_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_branch_company` `CREATE INDEX "IDX_branch_company" ON public.branches USING btree (company_id)`

## `companies`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('companies_id_seq'::regclass)` |
| `name` | `varchar` | no |  |
| `slug` | `varchar` | no |  |
| `status` | `varchar` | no | `'active'::character varying` |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `PK_d4bc3e82a314fa9e29f652c2c22` `PRIMARY KEY (id)`
- `UQ_b28b07d25e4324eee577de5496d` `UNIQUE (slug)`
- `companies_created_at_not_null` `NOT NULL created_at`
- `companies_id_not_null` `NOT NULL id`
- `companies_name_not_null` `NOT NULL name`
- `companies_slug_not_null` `NOT NULL slug`
- `companies_status_not_null` `NOT NULL status`
- `companies_updated_at_not_null` `NOT NULL updated_at`

## `company_users`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('company_users_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `user_id` | `int4` | no |  |
| `status` | `varchar` | no | `'active'::character varying` |
| `is_default` | `bool` | no | `false` |
| `last_accessed_at` | `timestamp` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `profile_photo_url` | `text` | yes |  |
| `profile_image_source` | `varchar` | yes |  |
| `default_avatar_id` | `int4` | yes |  |

### Constraints

- `FK_0363bc7120c6f81b0fdf3a77a8e` `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
- `FK_0a12e8588834314e38e43d6f5a7` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_company_users_default_avatar` `FOREIGN KEY (default_avatar_id) REFERENCES default_avatars(id) ON DELETE SET NULL`
- `PK_fcd31773e604355d8a473de888c` `PRIMARY KEY (id)`
- `UQ_company_users_company_user` `UNIQUE (company_id, user_id)`
- `company_users_company_id_not_null` `NOT NULL company_id`
- `company_users_created_at_not_null` `NOT NULL created_at`
- `company_users_id_not_null` `NOT NULL id`
- `company_users_is_default_not_null` `NOT NULL is_default`
- `company_users_status_not_null` `NOT NULL status`
- `company_users_updated_at_not_null` `NOT NULL updated_at`
- `company_users_user_id_not_null` `NOT NULL user_id`

## `departments`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('departments_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `parent_id` | `int4` | yes |  |
| `manager_employee_id` | `int4` | yes |  |
| `name` | `varchar` | no |  |
| `code` | `varchar` | yes |  |
| `description` | `text` | yes |  |
| `status` | `varchar` | no | `'active'::character varying` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_40b8818a0e3324c859199265503` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_541e3d07c93baa9cc42b149a5fb` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_700b0b13f494cb37b6ca929e79b` `FOREIGN KEY (parent_id) REFERENCES departments(id) ON DELETE SET NULL`
- `FK_7b93c514d09be175ed737eedd99` `FOREIGN KEY (manager_employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `PK_839517a681a86bb84cbcc6a1e9d` `PRIMARY KEY (id)`
- `UQ_department_code_company` `UNIQUE (company_id, code)`
- `departments_company_id_not_null` `NOT NULL company_id`
- `departments_created_at_not_null` `NOT NULL created_at`
- `departments_id_not_null` `NOT NULL id`
- `departments_name_not_null` `NOT NULL name`
- `departments_status_not_null` `NOT NULL status`
- `departments_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_department_branch` `CREATE INDEX "IDX_department_branch" ON public.departments USING btree (branch_id)`
- `IDX_department_company` `CREATE INDEX "IDX_department_company" ON public.departments USING btree (company_id)`
- `IDX_department_manager_employee` `CREATE INDEX "IDX_department_manager_employee" ON public.departments USING btree (manager_employee_id)`

## `employee_departments`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employee_departments_id_seq'::regclass)` |
| `employee_id` | `int4` | no |  |
| `department_id` | `int4` | no |  |
| `is_primary` | `bool` | no | `false` |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_b42531bfb853f20d06f11776535` `FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE`
- `FK_ed390b2466f6f70591a7d93e0a1` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `PK_d6f4db59d18786243c6a0607a37` `PRIMARY KEY (id)`
- `UQ_employee_department` `UNIQUE (employee_id, department_id)`
- `employee_departments_created_at_not_null` `NOT NULL created_at`
- `employee_departments_department_id_not_null` `NOT NULL department_id`
- `employee_departments_employee_id_not_null` `NOT NULL employee_id`
- `employee_departments_id_not_null` `NOT NULL id`
- `employee_departments_is_primary_not_null` `NOT NULL is_primary`

### Additional indexes

- `IDX_employee_department_department` `CREATE INDEX "IDX_employee_department_department" ON public.employee_departments USING btree (department_id)`

## `employee_device_identities`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employee_device_identities_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `employee_no` | `varchar` | no |  |
| `device_id` | `int4` | yes |  |
| `is_active` | `bool` | no | `true` |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_1486980f04f8bb7199992a49448` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_59fdde5885deec6e42807518786` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE SET NULL`
- `FK_834b72a19f57c6be6e912679a4f` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_9e573ea9309be6f984e30122ee2` `PRIMARY KEY (id)`
- `UQ_employee_device_identities_company_device_employee_no` `UNIQUE (company_id, device_id, employee_no)`
- `UQ_employee_device_identities_company_employee_device` `UNIQUE (company_id, employee_id, device_id)`
- `employee_device_identities_company_id_not_null` `NOT NULL company_id`
- `employee_device_identities_created_at_not_null` `NOT NULL created_at`
- `employee_device_identities_employee_id_not_null` `NOT NULL employee_id`
- `employee_device_identities_employee_no_not_null` `NOT NULL employee_no`
- `employee_device_identities_id_not_null` `NOT NULL id`
- `employee_device_identities_is_active_not_null` `NOT NULL is_active`
- `employee_device_identities_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_employee_device_identities_company_empno_device` `CREATE INDEX "IDX_employee_device_identities_company_empno_device" ON public.employee_device_identities USING btree (company_id, employee_no, device_id)`
- `IDX_employee_device_identities_company_id` `CREATE INDEX "IDX_employee_device_identities_company_id" ON public.employee_device_identities USING btree (company_id)`
- `IDX_employee_device_identities_device_id` `CREATE INDEX "IDX_employee_device_identities_device_id" ON public.employee_device_identities USING btree (device_id)`
- `IDX_employee_device_identities_employee_id` `CREATE INDEX "IDX_employee_device_identities_employee_id" ON public.employee_device_identities USING btree (employee_id)`
- `IDX_employee_device_identities_employee_no` `CREATE INDEX "IDX_employee_device_identities_employee_no" ON public.employee_device_identities USING btree (employee_no)`

## `employee_employment_events`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employee_employment_events_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `event_type` | `varchar` | no |  |
| `effective_date` | `date` | no |  |
| `title` | `varchar` | no |  |
| `description` | `text` | yes |  |
| `source_module` | `varchar` | yes |  |
| `source_entity_type` | `varchar` | yes |  |
| `source_entity_id` | `int4` | yes |  |
| `old_values` | `jsonb` | yes |  |
| `new_values` | `jsonb` | yes |  |
| `dedupe_key` | `varchar` | yes |  |
| `created_by_company_user_id` | `int4` | yes |  |
| `ip_address` | `varchar` | yes |  |
| `request_id` | `varchar` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |

### Constraints

- `employee_employment_events_company_id_fkey` `FOREIGN KEY (company_id) REFERENCES companies(id)`
- `employee_employment_events_company_id_not_null` `NOT NULL company_id`
- `employee_employment_events_created_at_not_null` `NOT NULL created_at`
- `employee_employment_events_effective_date_not_null` `NOT NULL effective_date`
- `employee_employment_events_employee_id_fkey` `FOREIGN KEY (employee_id) REFERENCES employees(id)`
- `employee_employment_events_employee_id_not_null` `NOT NULL employee_id`
- `employee_employment_events_event_type_not_null` `NOT NULL event_type`
- `employee_employment_events_id_not_null` `NOT NULL id`
- `employee_employment_events_pkey` `PRIMARY KEY (id)`
- `employee_employment_events_title_not_null` `NOT NULL title`

### Additional indexes

- `IDX_employee_employment_event_employee` `CREATE INDEX "IDX_employee_employment_event_employee" ON public.employee_employment_events USING btree (company_id, employee_id, effective_date)`
- `UQ_employee_employment_event_dedupe` `CREATE UNIQUE INDEX "UQ_employee_employment_event_dedupe" ON public.employee_employment_events USING btree (company_id, dedupe_key) WHERE (dedupe_key IS NOT NULL)`

## `employee_movements`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employee_movements_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `movement_no` | `varchar` | no |  |
| `movement_type` | `varchar` | no |  |
| `status` | `varchar` | no | `'DRAFT'::character varying` |
| `title` | `varchar` | no |  |
| `reason` | `text` | no |  |
| `effective_date` | `date` | no |  |
| `requested_by_company_user_id` | `int4` | yes |  |
| `submitted_at` | `timestamptz` | yes |  |
| `approved_at` | `timestamptz` | yes |  |
| `approved_by_company_user_id` | `int4` | yes |  |
| `applied_at` | `timestamptz` | yes |  |
| `cancelled_at` | `timestamptz` | yes |  |
| `rejected_at` | `timestamptz` | yes |  |
| `current_snapshot` | `jsonb` | no |  |
| `proposed_snapshot` | `jsonb` | no |  |
| `employee_version_at_creation` | `int4` | yes |  |
| `snapshot_hash` | `varchar` | no |  |
| `application_attempt_count` | `int4` | no | `0` |
| `application_failed_at` | `timestamptz` | yes |  |
| `application_error` | `text` | yes |  |
| `application_snapshot` | `jsonb` | yes |  |
| `metadata` | `jsonb` | yes |  |
| `employee_acknowledgement_required` | `bool` | no | `false` |
| `employee_acknowledged_at` | `timestamptz` | yes |  |
| `version` | `int4` | no |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `temporary_end_date` | `date` | yes |  |
| `reverses_movement_id` | `int4` | yes |  |
| `case_terms` | `jsonb` | yes |  |
| `case_decisions` | `jsonb` | yes |  |

### Constraints

- `CHK_employee_movement_temporary_window` `CHECK (temporary_end_date IS NULL OR temporary_end_date >= effective_date)`
- `FK_5c7a329bf72111b9fe0da014deb` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_686651b97579a8a2ea5a05f264e` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_b293738ae0847152eff20f4056a` `FOREIGN KEY (requested_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_ec7063de7c5968c9966ecfd57bc` `PRIMARY KEY (id)`
- `UQ_employee_movement_company_no` `UNIQUE (company_id, movement_no)`
- `employee_movements_application_attempt_count_not_null` `NOT NULL application_attempt_count`
- `employee_movements_company_id_not_null` `NOT NULL company_id`
- `employee_movements_created_at_not_null` `NOT NULL created_at`
- `employee_movements_current_snapshot_not_null` `NOT NULL current_snapshot`
- `employee_movements_effective_date_not_null` `NOT NULL effective_date`
- `employee_movements_employee_acknowledgement_required_not_null` `NOT NULL employee_acknowledgement_required`
- `employee_movements_employee_id_not_null` `NOT NULL employee_id`
- `employee_movements_id_not_null` `NOT NULL id`
- `employee_movements_movement_no_not_null` `NOT NULL movement_no`
- `employee_movements_movement_type_not_null` `NOT NULL movement_type`
- `employee_movements_proposed_snapshot_not_null` `NOT NULL proposed_snapshot`
- `employee_movements_reason_not_null` `NOT NULL reason`
- `employee_movements_reverses_movement_id_fkey` `FOREIGN KEY (reverses_movement_id) REFERENCES employee_movements(id) ON DELETE RESTRICT`
- `employee_movements_snapshot_hash_not_null` `NOT NULL snapshot_hash`
- `employee_movements_status_not_null` `NOT NULL status`
- `employee_movements_title_not_null` `NOT NULL title`
- `employee_movements_updated_at_not_null` `NOT NULL updated_at`
- `employee_movements_version_not_null` `NOT NULL version`

### Additional indexes

- `IDX_employee_movement_company_status` `CREATE INDEX "IDX_employee_movement_company_status" ON public.employee_movements USING btree (company_id, status)`
- `IDX_employee_movement_effective_date` `CREATE INDEX "IDX_employee_movement_effective_date" ON public.employee_movements USING btree (effective_date, status)`
- `IDX_employee_movement_employee` `CREATE INDEX "IDX_employee_movement_employee" ON public.employee_movements USING btree (company_id, employee_id)`
- `IDX_employee_movement_temporary_end` `CREATE INDEX "IDX_employee_movement_temporary_end" ON public.employee_movements USING btree (company_id, temporary_end_date) WHERE (temporary_end_date IS NOT NULL)`
- `UQ_employee_movement_active_reversal` `CREATE UNIQUE INDEX "UQ_employee_movement_active_reversal" ON public.employee_movements USING btree (company_id, reverses_movement_id) WHERE ((reverses_movement_id IS NOT NULL) AND ((status)::text <> ALL ((ARRAY['REJECTED'::character varying, 'CANCELLED'::character varying])::text[])))`

### Triggers

- `position_kpi_review_on_movement` `CREATE TRIGGER position_kpi_review_on_movement AFTER UPDATE OF status ON employee_movements FOR EACH ROW WHEN (new.status::text = 'APPLIED'::text AND old.status::text IS DISTINCT FROM new.status::text AND (new.movement_type::text = ANY (ARRAY['PROMOTION'::character varying, 'DEMOTION'::character varying, 'POSITION_CHANGE'::character varying, 'DEPARTMENT_TRANSFER'::character varying, 'BRANCH_TRANSFER'::character varying, 'COMPOSITE'::character varying]::text[]))) EXECUTE FUNCTION queue_position_kpi_movement_review()`

## `employee_timetables`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employee_timetables_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `timetable_id` | `int4` | no |  |
| `effective_from` | `date` | no |  |
| `effective_to` | `date` | yes |  |
| `status` | `employee_timetables_status_enum` | no | `'ACTIVE'::employee_timetables_status_enum` |
| `assigned_by` | `int4` | yes |  |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_14e68f0ffb284b71ee7f5aab334` `FOREIGN KEY (assigned_by) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_4f6df1947976854225b23410082` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE CASCADE`
- `FK_ba0243d21e533a2932b6fe51c0c` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_c75e781fa0a1cea10e91a22d9e4` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_05ef7ac6327453404203571e28f` `PRIMARY KEY (id)`
- `employee_timetables_company_id_not_null` `NOT NULL company_id`
- `employee_timetables_created_at_not_null` `NOT NULL created_at`
- `employee_timetables_effective_from_not_null` `NOT NULL effective_from`
- `employee_timetables_employee_id_not_null` `NOT NULL employee_id`
- `employee_timetables_id_not_null` `NOT NULL id`
- `employee_timetables_status_not_null` `NOT NULL status`
- `employee_timetables_timetable_id_not_null` `NOT NULL timetable_id`

### Additional indexes

- `IDX_employee_timetables_company_employee_status_from` `CREATE INDEX "IDX_employee_timetables_company_employee_status_from" ON public.employee_timetables USING btree (company_id, employee_id, status, effective_from)`
- `IDX_employee_timetables_company_id` `CREATE INDEX "IDX_employee_timetables_company_id" ON public.employee_timetables USING btree (company_id)`
- `IDX_employee_timetables_effective_from` `CREATE INDEX "IDX_employee_timetables_effective_from" ON public.employee_timetables USING btree (effective_from)`
- `IDX_employee_timetables_employee_id` `CREATE INDEX "IDX_employee_timetables_employee_id" ON public.employee_timetables USING btree (employee_id)`
- `IDX_employee_timetables_status` `CREATE INDEX "IDX_employee_timetables_status" ON public.employee_timetables USING btree (status)`
- `IDX_employee_timetables_timetable_id` `CREATE INDEX "IDX_employee_timetables_timetable_id" ON public.employee_timetables USING btree (timetable_id)`

## `employee_work_schedules`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employee_work_schedules_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `schedule_date` | `date` | no |  |
| `shift_id` | `int4` | yes |  |
| `timetable_id` | `int4` | yes |  |
| `timetable_day_shift_option_id` | `int4` | yes |  |
| `is_off_day` | `bool` | no | `false` |
| `status` | `varchar` | no | `'DRAFT'::character varying` |
| `source` | `varchar` | no | `'MANUAL'::character varying` |
| `assigned_by` | `int4` | yes |  |
| `published_by` | `int4` | yes |  |
| `published_at` | `timestamptz` | yes |  |
| `remarks` | `text` | yes |  |
| `created_at` | `timestamptz` | no | `now()` |
| `updated_at` | `timestamptz` | no | `now()` |

### Constraints

- `FK_employee_work_schedules_company` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_employee_work_schedules_employee` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_employee_work_schedules_option` `FOREIGN KEY (timetable_day_shift_option_id) REFERENCES timetable_day_shift_options(id) ON DELETE SET NULL`
- `FK_employee_work_schedules_shift` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `FK_employee_work_schedules_timetable` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE SET NULL`
- `PK_employee_work_schedules` `PRIMARY KEY (id)`
- `employee_work_schedules_company_id_not_null` `NOT NULL company_id`
- `employee_work_schedules_created_at_not_null` `NOT NULL created_at`
- `employee_work_schedules_employee_id_not_null` `NOT NULL employee_id`
- `employee_work_schedules_id_not_null` `NOT NULL id`
- `employee_work_schedules_is_off_day_not_null` `NOT NULL is_off_day`
- `employee_work_schedules_schedule_date_not_null` `NOT NULL schedule_date`
- `employee_work_schedules_source_not_null` `NOT NULL source`
- `employee_work_schedules_status_not_null` `NOT NULL status`
- `employee_work_schedules_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_employee_work_schedule_publish_lookup` `CREATE INDEX "IDX_employee_work_schedule_publish_lookup" ON public.employee_work_schedules USING btree (company_id, employee_id, schedule_date, status)`
- `UQ_employee_work_schedule_company_employee_date` `CREATE UNIQUE INDEX "UQ_employee_work_schedule_company_employee_date" ON public.employee_work_schedules USING btree (company_id, employee_id, schedule_date)`

## `employees`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('employees_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `company_user_id` | `int4` | yes |  |
| `employee_no` | `varchar` | no |  |
| `first_name` | `varchar` | no |  |
| `middle_name` | `varchar` | yes |  |
| `last_name` | `varchar` | no |  |
| `preferred_name` | `varchar` | yes |  |
| `gender` | `varchar` | no |  |
| `date_of_birth` | `date` | yes |  |
| `marital_status` | `varchar` | yes |  |
| `nationality` | `varchar` | yes |  |
| `profile_photo_url` | `text` | yes |  |
| `profile_image_source` | `employees_profile_image_source_enum` | yes |  |
| `default_avatar_id` | `int4` | yes |  |
| `primary_branch_id` | `int4` | yes |  |
| `primary_department_id` | `int4` | yes |  |
| `primary_position_id` | `int4` | yes |  |
| `grade_id` | `int4` | yes |  |
| `cost_center_id` | `int4` | yes |  |
| `employment_status` | `employees_employment_status_enum` | no | `'onboarding'::employees_employment_status_enum` |
| `employment_type` | `employees_employment_type_enum` | no | `'full_time'::employees_employment_type_enum` |
| `hire_date` | `date` | yes |  |
| `probation_start_date` | `date` | yes |  |
| `probation_end_date` | `date` | yes |  |
| `confirmation_due_date` | `date` | yes |  |
| `confirmation_date` | `date` | yes |  |
| `confirmation_status` | `varchar` | no | `'NOT_APPLICABLE'::character varying` |
| `confirmed_by_company_user_id` | `int4` | yes |  |
| `confirmation_notes` | `text` | yes |  |
| `exit_date` | `date` | yes |  |
| `reports_to` | `int4` | yes |  |
| `exit_reason` | `text` | yes |  |
| `notes` | `text` | yes |  |
| `metadata` | `json` | yes |  |
| `status_changed_at` | `timestamptz` | yes |  |
| `status_changed_by_company_user_id` | `int4` | yes |  |
| `version` | `int4` | no |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `attendance_exempt_from` | `date` | yes |  |
| `attendance_exempt_reason` | `varchar` | yes |  |
| `probation_required` | `bool` | yes |  |
| `payroll_external_number` | `varchar` | yes |  |

### Constraints

- `FK_15b8425f2c72b1c6b951045a595` `FOREIGN KEY (primary_position_id) REFERENCES positions(id) ON DELETE SET NULL`
- `FK_52da1db0c9946a0c7d42aa11490` `FOREIGN KEY (default_avatar_id) REFERENCES default_avatars(id) ON DELETE SET NULL`
- `FK_54f7dccd8e107a214268564b668` `FOREIGN KEY (confirmed_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_640b443f67415a68f5386f5e36e` `FOREIGN KEY (company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_6a6e3e4cd4f6e58ffa33683e570` `FOREIGN KEY (reports_to) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_78c4d0dd8c753633afce6ecaf67` `FOREIGN KEY (primary_department_id) REFERENCES departments(id) ON DELETE SET NULL`
- `FK_7f3eeef59eece4147effe7bfa6a` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_834e3e28c53daacca81c336e846` `FOREIGN KEY (status_changed_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_a502ebb959f9761bf1acafc42de` `FOREIGN KEY (cost_center_id) REFERENCES cost_centers(id) ON DELETE SET NULL`
- `FK_c34b7eb9e6173d4942aaaa0d3cc` `FOREIGN KEY (grade_id) REFERENCES employee_grades(id) ON DELETE SET NULL`
- `FK_ebb588125dcb322894cb6494f26` `FOREIGN KEY (primary_branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `PK_b9535a98350d5b26e7eb0c26af4` `PRIMARY KEY (id)`
- `UQ_employee_company_employee_no` `UNIQUE (company_id, employee_no)`
- `UQ_employee_company_user` `UNIQUE (company_user_id)`
- `employees_company_id_not_null` `NOT NULL company_id`
- `employees_confirmation_status_not_null` `NOT NULL confirmation_status`
- `employees_created_at_not_null` `NOT NULL created_at`
- `employees_employee_no_not_null` `NOT NULL employee_no`
- `employees_employment_status_not_null` `NOT NULL employment_status`
- `employees_employment_type_not_null` `NOT NULL employment_type`
- `employees_first_name_not_null` `NOT NULL first_name`
- `employees_gender_not_null` `NOT NULL gender`
- `employees_id_not_null` `NOT NULL id`
- `employees_last_name_not_null` `NOT NULL last_name`
- `employees_updated_at_not_null` `NOT NULL updated_at`
- `employees_version_not_null` `NOT NULL version`
- `uq_wage_adjustment_employee_company` `UNIQUE (company_id, id)`

### Additional indexes

- `IDX_employee_company` `CREATE INDEX "IDX_employee_company" ON public.employees USING btree (company_id)`
- `IDX_employee_employee_no` `CREATE INDEX "IDX_employee_employee_no" ON public.employees USING btree (employee_no)`
- `IDX_employee_employment_status` `CREATE INDEX "IDX_employee_employment_status" ON public.employees USING btree (employment_status)`
- `IDX_employee_primary_branch` `CREATE INDEX "IDX_employee_primary_branch" ON public.employees USING btree (primary_branch_id)`
- `IDX_employee_primary_department` `CREATE INDEX "IDX_employee_primary_department" ON public.employees USING btree (primary_department_id)`
- `IDX_employee_primary_position` `CREATE INDEX "IDX_employee_primary_position" ON public.employees USING btree (primary_position_id)`
- `IDX_employee_reports_to` `CREATE INDEX "IDX_employee_reports_to" ON public.employees USING btree (reports_to)`
- `UQ_employee_external_payroll_number` `CREATE UNIQUE INDEX "UQ_employee_external_payroll_number" ON public.employees USING btree (company_id, lower((payroll_external_number)::text)) WHERE (payroll_external_number IS NOT NULL)`

### Triggers

- `employee_staffing_capacity` `CREATE TRIGGER employee_staffing_capacity BEFORE INSERT OR UPDATE OF company_id, primary_department_id, primary_position_id, employment_status ON employees FOR EACH ROW EXECUTE FUNCTION hrms_check_staffing_capacity()`
- `queue_hire_kpi_review` `CREATE TRIGGER queue_hire_kpi_review AFTER INSERT OR UPDATE OF employment_status, primary_position_id ON employees FOR EACH ROW EXECUTE FUNCTION queue_hire_kpi_review()`

## `field_visit_location_events`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('field_visit_location_events_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `field_visit_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `event_type` | `varchar` | no |  |
| `latitude` | `numeric` | yes |  |
| `longitude` | `numeric` | yes |  |
| `accuracy_meters` | `numeric` | yes |  |
| `captured_at` | `timestamptz` | no |  |
| `received_at` | `timestamptz` | no |  |
| `timezone_offset_minutes` | `int4` | yes |  |
| `device_identifier` | `varchar` | yes |  |
| `device_info` | `jsonb` | yes |  |
| `address` | `text` | yes |  |
| `address_status` | `varchar` | no | `'PENDING'::character varying` |
| `distance_from_planned_location_meters` | `numeric` | yes |  |
| `location_validation_status` | `varchar` | no |  |
| `location_validation_result` | `jsonb` | no |  |
| `is_offline_capture` | `bool` | no | `false` |
| `client_request_id` | `uuid` | no |  |
| `selfie_document_id` | `int4` | yes |  |
| `attendance_mobile_punch_id` | `int4` | yes |  |
| `raw_payload_hash` | `varchar` | no |  |
| `legal_hold` | `bool` | no | `false` |
| `created_at` | `timestamp` | no | `now()` |
| `attendance_sync_status` | `varchar` | yes |  |
| `attendance_sync_message` | `text` | yes |  |

### Constraints

- `PK_f30da4ddba00bc6a41dd2e0dad3` `PRIMARY KEY (id)`
- `UQ_field_visit_event_type` `UNIQUE (field_visit_id, event_type)`
- `UQ_field_visit_location_event_request` `UNIQUE (company_id, employee_id, client_request_id)`
- `field_visit_location_events_address_status_not_null` `NOT NULL address_status`
- `field_visit_location_events_captured_at_not_null` `NOT NULL captured_at`
- `field_visit_location_events_client_request_id_not_null` `NOT NULL client_request_id`
- `field_visit_location_events_company_id_not_null` `NOT NULL company_id`
- `field_visit_location_events_created_at_not_null` `NOT NULL created_at`
- `field_visit_location_events_employee_id_not_null` `NOT NULL employee_id`
- `field_visit_location_events_event_type_not_null` `NOT NULL event_type`
- `field_visit_location_events_field_visit_id_not_null` `NOT NULL field_visit_id`
- `field_visit_location_events_id_not_null` `NOT NULL id`
- `field_visit_location_events_is_offline_capture_not_null` `NOT NULL is_offline_capture`
- `field_visit_location_events_legal_hold_not_null` `NOT NULL legal_hold`
- `field_visit_location_events_location_validation_result_not_null` `NOT NULL location_validation_result`
- `field_visit_location_events_location_validation_status_not_null` `NOT NULL location_validation_status`
- `field_visit_location_events_raw_payload_hash_not_null` `NOT NULL raw_payload_hash`
- `field_visit_location_events_received_at_not_null` `NOT NULL received_at`

### Additional indexes

- `IDX_field_visit_location_event_time` `CREATE INDEX "IDX_field_visit_location_event_time" ON public.field_visit_location_events USING btree (captured_at)`

## `hikvision_attendance_logs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('hikvision_attendance_logs_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `device_id` | `int4` | yes |  |
| `employee_id` | `int4` | yes |  |
| `is_employee_mapped` | `bool` | no | `false` |
| `employee_no` | `varchar` | no | `''::character varying` |
| `employee_name` | `varchar` | yes |  |
| `card_no` | `varchar` | yes |  |
| `event_time` | `timestamp` | no |  |
| `major` | `int4` | no |  |
| `minor` | `int4` | no |  |
| `event_type` | `varchar` | yes |  |
| `attendance_status` | `varchar` | yes |  |
| `verify_mode` | `varchar` | yes |  |
| `door_no` | `int4` | yes |  |
| `card_reader_no` | `int4` | yes |  |
| `card_reader_kind` | `varchar` | yes |  |
| `serial_no` | `varchar` | yes |  |
| `device_time` | `timestamp` | yes |  |
| `device_no` | `varchar` | yes |  |
| `remote_host_addr` | `varchar` | yes |  |
| `net_user` | `varchar` | yes |  |
| `user_type` | `varchar` | yes |  |
| `status_value` | `int4` | yes |  |
| `event_key` | `varchar` | no |  |
| `raw_payload` | `jsonb` | no |  |
| `payload_hash` | `varchar` | yes |  |
| `received_at` | `timestamptz` | no | `now()` |
| `source_timezone` | `varchar` | yes |  |
| `processing_status` | `hikvision_attendance_logs_processing_status_enum` | no | `'PENDING'::hikvision_attendance_logs_processing_status_enum` |
| `processing_attempts` | `int4` | no | `0` |
| `processed_at` | `timestamp` | yes |  |
| `last_processing_error` | `varchar` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | yes | `now()` |

### Constraints

- `FK_150f505cbf7cc2e8efaec982133` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL`
- `FK_3b539de847a12542b9a2344fe1e` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE SET NULL`
- `FK_6670a08fdfe2b9dc805f038ca4e` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_871b6be55773756513fb5f32407` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_b80c07d0bd3af14f17a04685006` `PRIMARY KEY (id)`
- `UQ_d707f4dc7aa076d8f48cba3e163` `UNIQUE (event_key)`
- `UQ_hik_att_logs_dev_emp_evt_maj_min_reader_door` `UNIQUE (device_id, employee_no, event_time, major, minor, card_reader_no, door_no)`
- `hikvision_attendance_logs_company_id_not_null` `NOT NULL company_id`
- `hikvision_attendance_logs_created_at_not_null` `NOT NULL created_at`
- `hikvision_attendance_logs_employee_no_not_null` `NOT NULL employee_no`
- `hikvision_attendance_logs_event_key_not_null` `NOT NULL event_key`
- `hikvision_attendance_logs_event_time_not_null` `NOT NULL event_time`
- `hikvision_attendance_logs_id_not_null` `NOT NULL id`
- `hikvision_attendance_logs_is_employee_mapped_not_null` `NOT NULL is_employee_mapped`
- `hikvision_attendance_logs_major_not_null` `NOT NULL major`
- `hikvision_attendance_logs_minor_not_null` `NOT NULL minor`
- `hikvision_attendance_logs_processing_attempts_not_null` `NOT NULL processing_attempts`
- `hikvision_attendance_logs_processing_status_not_null` `NOT NULL processing_status`
- `hikvision_attendance_logs_raw_payload_not_null` `NOT NULL raw_payload`
- `hikvision_attendance_logs_received_at_not_null` `NOT NULL received_at`

### Additional indexes

- `IDX_hikvision_attendance_logs_branch_id` `CREATE INDEX "IDX_hikvision_attendance_logs_branch_id" ON public.hikvision_attendance_logs USING btree (branch_id)`
- `IDX_hikvision_attendance_logs_company_id` `CREATE INDEX "IDX_hikvision_attendance_logs_company_id" ON public.hikvision_attendance_logs USING btree (company_id)`
- `IDX_hikvision_attendance_logs_device_event_time` `CREATE INDEX "IDX_hikvision_attendance_logs_device_event_time" ON public.hikvision_attendance_logs USING btree (device_id, event_time)`
- `IDX_hikvision_attendance_logs_device_id` `CREATE INDEX "IDX_hikvision_attendance_logs_device_id" ON public.hikvision_attendance_logs USING btree (device_id)`
- `IDX_hikvision_attendance_logs_door_no` `CREATE INDEX "IDX_hikvision_attendance_logs_door_no" ON public.hikvision_attendance_logs USING btree (door_no)`
- `IDX_hikvision_attendance_logs_employee_id` `CREATE INDEX "IDX_hikvision_attendance_logs_employee_id" ON public.hikvision_attendance_logs USING btree (employee_id)`
- `IDX_hikvision_attendance_logs_employee_no` `CREATE INDEX "IDX_hikvision_attendance_logs_employee_no" ON public.hikvision_attendance_logs USING btree (employee_no)`
- `IDX_hikvision_attendance_logs_event_key` `CREATE UNIQUE INDEX "IDX_hikvision_attendance_logs_event_key" ON public.hikvision_attendance_logs USING btree (event_key)`
- `IDX_hikvision_attendance_logs_event_time` `CREATE INDEX "IDX_hikvision_attendance_logs_event_time" ON public.hikvision_attendance_logs USING btree (event_time)`
- `IDX_hikvision_attendance_logs_is_employee_mapped` `CREATE INDEX "IDX_hikvision_attendance_logs_is_employee_mapped" ON public.hikvision_attendance_logs USING btree (is_employee_mapped)`
- `IDX_hikvision_attendance_logs_major` `CREATE INDEX "IDX_hikvision_attendance_logs_major" ON public.hikvision_attendance_logs USING btree (major)`
- `IDX_hikvision_attendance_logs_minor` `CREATE INDEX "IDX_hikvision_attendance_logs_minor" ON public.hikvision_attendance_logs USING btree (minor)`
- `IDX_hikvision_attendance_logs_processing_status` `CREATE INDEX "IDX_hikvision_attendance_logs_processing_status" ON public.hikvision_attendance_logs USING btree (processing_status)`
- `IDX_hikvision_attendance_logs_serial_no` `CREATE INDEX "IDX_hikvision_attendance_logs_serial_no" ON public.hikvision_attendance_logs USING btree (serial_no)`

## `hikvision_attendance_sync_jobs`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('hikvision_attendance_sync_jobs_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `device_id` | `int4` | no |  |
| `queue_job_id` | `varchar` | yes |  |
| `active_job_key` | `varchar` | yes |  |
| `status` | `hikvision_attendance_sync_jobs_status_enum` | no | `'PENDING'::hikvision_attendance_sync_jobs_status_enum` |
| `result_status` | `varchar` | yes |  |
| `sync_start_time` | `varchar` | no |  |
| `sync_end_time` | `varchar` | no |  |
| `requested_by_user_id` | `int4` | yes |  |
| `requested_by_company_user_id` | `int4` | yes |  |
| `started_at` | `timestamp` | yes |  |
| `completed_at` | `timestamp` | yes |  |
| `total_records_pulled` | `int4` | no | `0` |
| `total_records_saved` | `int4` | no | `0` |
| `error_message` | `text` | yes |  |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_5fc0293fc22fcb44c4b58769aa9` `FOREIGN KEY (device_id) REFERENCES attendance_devices(id) ON DELETE CASCADE`
- `FK_adc76a95bfeb081af069219e8d3` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_d0b70c18170fc5a7ce50b945d03` `PRIMARY KEY (id)`
- `hikvision_attendance_sync_jobs_company_id_not_null` `NOT NULL company_id`
- `hikvision_attendance_sync_jobs_created_at_not_null` `NOT NULL created_at`
- `hikvision_attendance_sync_jobs_device_id_not_null` `NOT NULL device_id`
- `hikvision_attendance_sync_jobs_id_not_null` `NOT NULL id`
- `hikvision_attendance_sync_jobs_status_not_null` `NOT NULL status`
- `hikvision_attendance_sync_jobs_sync_end_time_not_null` `NOT NULL sync_end_time`
- `hikvision_attendance_sync_jobs_sync_start_time_not_null` `NOT NULL sync_start_time`
- `hikvision_attendance_sync_jobs_total_records_pulled_not_null` `NOT NULL total_records_pulled`
- `hikvision_attendance_sync_jobs_total_records_saved_not_null` `NOT NULL total_records_saved`
- `hikvision_attendance_sync_jobs_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_hikvision_att_sync_jobs_company_device_created` `CREATE INDEX "IDX_hikvision_att_sync_jobs_company_device_created" ON public.hikvision_attendance_sync_jobs USING btree (company_id, device_id, created_at)`
- `IDX_hikvision_att_sync_jobs_company_id` `CREATE INDEX "IDX_hikvision_att_sync_jobs_company_id" ON public.hikvision_attendance_sync_jobs USING btree (company_id)`
- `IDX_hikvision_att_sync_jobs_created_at` `CREATE INDEX "IDX_hikvision_att_sync_jobs_created_at" ON public.hikvision_attendance_sync_jobs USING btree (created_at)`
- `IDX_hikvision_att_sync_jobs_device_id` `CREATE INDEX "IDX_hikvision_att_sync_jobs_device_id" ON public.hikvision_attendance_sync_jobs USING btree (device_id)`
- `IDX_hikvision_att_sync_jobs_status` `CREATE INDEX "IDX_hikvision_att_sync_jobs_status" ON public.hikvision_attendance_sync_jobs USING btree (status)`
- `UQ_hikvision_att_sync_jobs_active_job_key` `CREATE UNIQUE INDEX "UQ_hikvision_att_sync_jobs_active_job_key" ON public.hikvision_attendance_sync_jobs USING btree (active_job_key)`
- `UQ_hikvision_att_sync_jobs_queue_job_id` `CREATE UNIQUE INDEX "UQ_hikvision_att_sync_jobs_queue_job_id" ON public.hikvision_attendance_sync_jobs USING btree (queue_job_id)`

## `holiday_groups`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('holiday_groups_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `description` | `text` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_1ccdd04f09c607254d1264d596d` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_5ed5b64452ad513ab12a3de1194` `PRIMARY KEY (id)`
- `holiday_groups_company_id_not_null` `NOT NULL company_id`
- `holiday_groups_created_at_not_null` `NOT NULL created_at`
- `holiday_groups_id_not_null` `NOT NULL id`
- `holiday_groups_name_not_null` `NOT NULL name`
- `holiday_groups_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_holiday_groups_company_id` `CREATE INDEX "IDX_holiday_groups_company_id" ON public.holiday_groups USING btree (company_id)`
- `UQ_holiday_groups_company_name` `CREATE UNIQUE INDEX "UQ_holiday_groups_company_name" ON public.holiday_groups USING btree (company_id, name)`

## `leave_request_approvals`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('leave_request_approvals_id_seq'::regclass)` |
| `leave_request_id` | `int4` | no |  |
| `workflow_step_id` | `int4` | yes |  |
| `approval_level` | `int4` | no |  |
| `approval_cycle` | `int4` | no | `1` |
| `approver_company_user_id` | `int4` | yes |  |
| `status` | `leave_request_approvals_status_enum` | no | `'pending'::leave_request_approvals_status_enum` |
| `action` | `varchar` | yes |  |
| `comments` | `text` | yes |  |
| `signature_url` | `text` | yes |  |
| `acted_at` | `timestamp` | yes |  |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_1b3354f3879c4eb2d0639ed0934` `FOREIGN KEY (leave_request_id) REFERENCES leave_requests(id) ON DELETE CASCADE`
- `FK_66c2722ee08966489cdbcd65a6f` `FOREIGN KEY (workflow_step_id) REFERENCES leave_approval_workflow_steps(id) ON DELETE SET NULL`
- `FK_837e805f48253f7d6987ba33a37` `FOREIGN KEY (approver_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_dc6dbf16c5fe64863568c3bdb4f` `PRIMARY KEY (id)`
- `leave_request_approvals_approval_cycle_not_null` `NOT NULL approval_cycle`
- `leave_request_approvals_approval_level_not_null` `NOT NULL approval_level`
- `leave_request_approvals_created_at_not_null` `NOT NULL created_at`
- `leave_request_approvals_id_not_null` `NOT NULL id`
- `leave_request_approvals_leave_request_id_not_null` `NOT NULL leave_request_id`
- `leave_request_approvals_status_not_null` `NOT NULL status`

### Additional indexes

- `IDX_leave_request_approval_actor` `CREATE INDEX "IDX_leave_request_approval_actor" ON public.leave_request_approvals USING btree (approver_company_user_id)`
- `IDX_leave_request_approval_leave_request` `CREATE INDEX "IDX_leave_request_approval_leave_request" ON public.leave_request_approvals USING btree (leave_request_id)`
- `IDX_leave_request_approval_status` `CREATE INDEX "IDX_leave_request_approval_status" ON public.leave_request_approvals USING btree (status)`

## `leave_requests`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('leave_requests_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `leave_type_id` | `int4` | no |  |
| `leave_no` | `varchar` | no |  |
| `start_date` | `date` | no |  |
| `end_date` | `date` | no |  |
| `duration_type` | `leave_requests_duration_type_enum` | no | `'FULL_DAY'::leave_requests_duration_type_enum` |
| `half_day_session` | `leave_requests_half_day_session_enum` | yes |  |
| `start_time` | `time` | yes |  |
| `end_time` | `time` | yes |  |
| `requested_minutes` | `int4` | yes |  |
| `total_days` | `numeric` | no |  |
| `calculation_snapshot` | `jsonb` | yes |  |
| `calculation_hash` | `varchar` | yes |  |
| `calculation_version` | `int4` | no | `1` |
| `reason` | `text` | no |  |
| `current_approval_level` | `int4` | no | `0` |
| `status` | `leave_requests_status_enum` | no | `'draft'::leave_requests_status_enum` |
| `rejection_reason` | `text` | yes |  |
| `approval_cycle` | `int4` | no | `1` |
| `workflow_version` | `int4` | yes |  |
| `workflow_snapshot` | `jsonb` | yes |  |
| `returned_at` | `timestamp` | yes |  |
| `return_reason` | `text` | yes |  |
| `applied_at` | `timestamp` | yes |  |
| `created_by_company_user_id` | `int4` | no |  |
| `approved_at` | `timestamp` | yes |  |
| `cancelled_at` | `timestamp` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `version` | `int4` | no |  |
| `evidence_required` | `bool` | yes |  |
| `evidence_due_at` | `timestamptz` | yes |  |
| `evidence_received_at` | `timestamptz` | yes |  |
| `evidence_last_reminder_at` | `timestamptz` | yes |  |
| `routing_required` | `bool` | no | `false` |
| `stage_entered_at` | `timestamp` | yes |  |
| `stage_reminded_at` | `timestamp` | yes |  |
| `stage_escalated_at` | `timestamp` | yes |  |
| `stage_escalation_count` | `int4` | no | `0` |
| `stage_overdue_flagged_at` | `timestamp` | yes |  |
| `verification_token` | `varchar` | yes |  |
| `notice_override_reason` | `text` | yes |  |
| `notice_overridden_at` | `timestamptz` | yes |  |
| `notice_overridden_by_company_user_id` | `int4` | yes |  |
| `event_date` | `date` | yes |  |
| `pay_breakdown` | `jsonb` | yes |  |
| `expected_return_date` | `date` | yes |  |
| `actual_return_date` | `date` | yes |  |
| `return_confirmation_reference` | `text` | yes |  |
| `extends_request_id` | `int4` | yes |  |
| `return_superseded_by_id` | `int4` | yes |  |
| `closure_disposition` | `text` | yes |  |

### Constraints

- `FK_3483ae1e96704c26e2367ee1a9d` `FOREIGN KEY (created_by_company_user_id) REFERENCES company_users(id) ON DELETE CASCADE`
- `FK_43c15abe870cf2a725b3d722b78` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_52b4b7c7d295e204add6dbe0a09` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_54a57db316598806786c2b95323` `FOREIGN KEY (leave_type_id) REFERENCES leave_types(id) ON DELETE CASCADE`
- `PK_d3abcf9a16cef1450129e06fa9f` `PRIMARY KEY (id)`
- `UQ_leave_request_company_no` `UNIQUE (company_id, leave_no)`
- `leave_requests_approval_cycle_not_null` `NOT NULL approval_cycle`
- `leave_requests_calculation_version_not_null` `NOT NULL calculation_version`
- `leave_requests_closure_disposition_check` `CHECK (closure_disposition = ANY (ARRAY['withdrawn'::text, 'expired'::text, 'cancelled'::text]))`
- `leave_requests_company_id_not_null` `NOT NULL company_id`
- `leave_requests_created_at_not_null` `NOT NULL created_at`
- `leave_requests_created_by_company_user_id_not_null` `NOT NULL created_by_company_user_id`
- `leave_requests_current_approval_level_not_null` `NOT NULL current_approval_level`
- `leave_requests_duration_type_not_null` `NOT NULL duration_type`
- `leave_requests_employee_id_not_null` `NOT NULL employee_id`
- `leave_requests_end_date_not_null` `NOT NULL end_date`
- `leave_requests_extends_request_id_fkey` `FOREIGN KEY (extends_request_id) REFERENCES leave_requests(id) ON DELETE RESTRICT`
- `leave_requests_id_not_null` `NOT NULL id`
- `leave_requests_leave_no_not_null` `NOT NULL leave_no`
- `leave_requests_leave_type_id_not_null` `NOT NULL leave_type_id`
- `leave_requests_reason_not_null` `NOT NULL reason`
- `leave_requests_return_superseded_by_id_fkey` `FOREIGN KEY (return_superseded_by_id) REFERENCES leave_requests(id) ON DELETE SET NULL`
- `leave_requests_routing_required_not_null` `NOT NULL routing_required`
- `leave_requests_stage_escalation_count_not_null` `NOT NULL stage_escalation_count`
- `leave_requests_start_date_not_null` `NOT NULL start_date`
- `leave_requests_status_not_null` `NOT NULL status`
- `leave_requests_total_days_not_null` `NOT NULL total_days`
- `leave_requests_updated_at_not_null` `NOT NULL updated_at`
- `leave_requests_version_not_null` `NOT NULL version`

### Additional indexes

- `IDX_leave_request_company` `CREATE INDEX "IDX_leave_request_company" ON public.leave_requests USING btree (company_id)`
- `IDX_leave_request_employee` `CREATE INDEX "IDX_leave_request_employee" ON public.leave_requests USING btree (employee_id)`
- `IDX_leave_request_period` `CREATE INDEX "IDX_leave_request_period" ON public.leave_requests USING btree (start_date, end_date)`
- `IDX_leave_request_status` `CREATE INDEX "IDX_leave_request_status" ON public.leave_requests USING btree (status)`
- `IDX_leave_request_type` `CREATE INDEX "IDX_leave_request_type" ON public.leave_requests USING btree (leave_type_id)`
- `IDX_leave_requests_expected_return` `CREATE INDEX "IDX_leave_requests_expected_return" ON public.leave_requests USING btree (company_id, expected_return_date) WHERE ((expected_return_date IS NOT NULL) AND (actual_return_date IS NULL))`
- `UQ_leave_active_extension` `CREATE UNIQUE INDEX "UQ_leave_active_extension" ON public.leave_requests USING btree (company_id, extends_request_id) WHERE ((extends_request_id IS NOT NULL) AND (status <> ALL (ARRAY['cancelled'::leave_requests_status_enum, 'rejected'::leave_requests_status_enum])))`
- `UQ_leave_request_verification_token` `CREATE UNIQUE INDEX "UQ_leave_request_verification_token" ON public.leave_requests USING btree (verification_token)`
- `idx_leave_evidence_due` `CREATE INDEX idx_leave_evidence_due ON public.leave_requests USING btree (evidence_due_at) WHERE ((evidence_required = true) AND (evidence_received_at IS NULL))`

## `leave_types`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('leave_types_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `code` | `varchar` | no |  |
| `description` | `text` | yes |  |
| `is_paid` | `bool` | no | `true` |
| `requires_attachment` | `bool` | no | `false` |
| `is_carry_forward_allowed` | `bool` | no | `false` |
| `max_carry_forward_days` | `numeric` | yes | `'0'::numeric` |
| `max_days_per_year` | `numeric` | no | `'0'::numeric` |
| `gender_restriction` | `leave_types_gender_restriction_enum` | no | `'any'::leave_types_gender_restriction_enum` |
| `status` | `leave_types_status_enum` | no | `'active'::leave_types_status_enum` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `allow_deferred_attachment` | `bool` | no | `false` |
| `attachment_grace_days` | `int4` | no | `3` |
| `comp_off_enabled` | `bool` | no | `false` |
| `comp_off_expiry_days` | `int4` | yes |  |
| `comp_off_requires_approval` | `bool` | no | `true` |
| `sandwich_rule` | `bool` | no | `false` |
| `attachment_required_after_days` | `numeric` | yes |  |
| `auto_approve_after_days` | `int4` | yes |  |

### Constraints

- `FK_dd27cdf2939bc23d54c5a76ffee` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_359223e0755d19711813cd07394` `PRIMARY KEY (id)`
- `UQ_leave_type_company_code` `UNIQUE (company_id, code)`
- `leave_types_allow_deferred_attachment_not_null` `NOT NULL allow_deferred_attachment`
- `leave_types_attachment_grace_days_check` `CHECK (attachment_grace_days >= 1 AND attachment_grace_days <= 365)`
- `leave_types_attachment_grace_days_not_null` `NOT NULL attachment_grace_days`
- `leave_types_attachment_required_after_days_check` `CHECK (attachment_required_after_days IS NULL OR attachment_required_after_days >= 0::numeric)`
- `leave_types_auto_approve_after_days_check` `CHECK (auto_approve_after_days IS NULL OR auto_approve_after_days >= 1 AND auto_approve_after_days <= 90)`
- `leave_types_code_not_null` `NOT NULL code`
- `leave_types_comp_off_enabled_not_null` `NOT NULL comp_off_enabled`
- `leave_types_comp_off_requires_approval_not_null` `NOT NULL comp_off_requires_approval`
- `leave_types_company_id_not_null` `NOT NULL company_id`
- `leave_types_created_at_not_null` `NOT NULL created_at`
- `leave_types_gender_restriction_not_null` `NOT NULL gender_restriction`
- `leave_types_id_not_null` `NOT NULL id`
- `leave_types_is_carry_forward_allowed_not_null` `NOT NULL is_carry_forward_allowed`
- `leave_types_is_paid_not_null` `NOT NULL is_paid`
- `leave_types_max_days_per_year_not_null` `NOT NULL max_days_per_year`
- `leave_types_name_not_null` `NOT NULL name`
- `leave_types_requires_attachment_not_null` `NOT NULL requires_attachment`
- `leave_types_sandwich_rule_not_null` `NOT NULL sandwich_rule`
- `leave_types_status_not_null` `NOT NULL status`
- `leave_types_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_leave_type_company` `CREATE INDEX "IDX_leave_type_company" ON public.leave_types USING btree (company_id)`

## `notification_outbox_events`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('notification_outbox_events_id_seq'::regclass)` |
| `notification_id` | `int4` | no |  |
| `status` | `varchar` | no | `'PENDING'::character varying` |
| `attempt_count` | `int4` | no | `0` |
| `last_error` | `text` | yes |  |
| `processed_at` | `timestamptz` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `next_attempt_at` | `timestamptz` | yes |  |

### Constraints

- `PK_69175887d92408d2a6878f36808` `PRIMARY KEY (id)`
- `notification_outbox_events_attempt_count_not_null` `NOT NULL attempt_count`
- `notification_outbox_events_created_at_not_null` `NOT NULL created_at`
- `notification_outbox_events_id_not_null` `NOT NULL id`
- `notification_outbox_events_notification_id_not_null` `NOT NULL notification_id`
- `notification_outbox_events_status_not_null` `NOT NULL status`

### Additional indexes

- `IDX_notification_outbox_status_created` `CREATE INDEX "IDX_notification_outbox_status_created" ON public.notification_outbox_events USING btree (status, created_at)`

## `organization_employees`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('organization_employees_id_seq'::regclass)` |
| `organization_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `employee_no` | `varchar` | no |  |
| `employee_name` | `varchar` | yes |  |
| `metadata` | `json` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_1eb96417b3e2feac649ffac9797` `FOREIGN KEY (organization_id) REFERENCES access_organizations(id) ON DELETE CASCADE`
- `FK_eebf2ac18ec125226b412c2beea` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `PK_2eeea96ee7025b3194723c3b738` `PRIMARY KEY (id)`
- `UQ_organization_employees_employee` `UNIQUE (employee_id)`
- `UQ_organization_employees_organization_employee` `UNIQUE (organization_id, employee_id)`
- `organization_employees_created_at_not_null` `NOT NULL created_at`
- `organization_employees_employee_id_not_null` `NOT NULL employee_id`
- `organization_employees_employee_no_not_null` `NOT NULL employee_no`
- `organization_employees_id_not_null` `NOT NULL id`
- `organization_employees_organization_id_not_null` `NOT NULL organization_id`
- `organization_employees_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_organization_employees_employee_id` `CREATE INDEX "IDX_organization_employees_employee_id" ON public.organization_employees USING btree (employee_id)`
- `IDX_organization_employees_organization_id` `CREATE INDEX "IDX_organization_employees_organization_id" ON public.organization_employees USING btree (organization_id)`

## `payroll_calendars`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('payroll_calendars_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `code` | `varchar` | no |  |
| `name` | `varchar` | no |  |
| `frequency` | `varchar` | no | `'MONTHLY'::character varying` |
| `start_date` | `date` | no |  |
| `end_date` | `date` | no |  |
| `payment_day` | `int2` | no |  |
| `cutoff_day` | `int2` | no |  |
| `status` | `varchar` | no | `'DRAFT'::character varying` |
| `is_default` | `bool` | no | `false` |
| `created_by_company_user_id` | `int4` | yes |  |
| `updated_by_company_user_id` | `int4` | yes |  |
| `version` | `int4` | no |  |
| `created_at` | `timestamptz` | no | `now()` |
| `updated_at` | `timestamptz` | no | `now()` |
| `non_working_day_rule` | `varchar` | no | `'PREVIOUS_WORKING_DAY'::character varying` |
| `month_rules` | `jsonb` | no | `'[]'::jsonb` |

### Constraints

- `CHK_payroll_calendar_dates` `CHECK (end_date >= start_date)`
- `CHK_payroll_calendar_days` `CHECK (payment_day >= 1 AND payment_day <= 31 AND cutoff_day >= 1 AND cutoff_day <= 31)`
- `CHK_payroll_calendar_non_working_day_rule` `CHECK (non_working_day_rule::text = ANY (ARRAY['PREVIOUS_WORKING_DAY'::character varying, 'NEXT_WORKING_DAY'::character varying, 'NO_ADJUSTMENT'::character varying]::text[]))`
- `PK_5366891c9e968fe6da39f0f7bc8` `PRIMARY KEY (id)`
- `UQ_payroll_calendar_code` `UNIQUE (company_id, code)`
- `payroll_calendars_code_not_null` `NOT NULL code`
- `payroll_calendars_company_id_not_null` `NOT NULL company_id`
- `payroll_calendars_created_at_not_null` `NOT NULL created_at`
- `payroll_calendars_cutoff_day_not_null` `NOT NULL cutoff_day`
- `payroll_calendars_end_date_not_null` `NOT NULL end_date`
- `payroll_calendars_frequency_not_null` `NOT NULL frequency`
- `payroll_calendars_id_not_null` `NOT NULL id`
- `payroll_calendars_is_default_not_null` `NOT NULL is_default`
- `payroll_calendars_month_rules_not_null` `NOT NULL month_rules`
- `payroll_calendars_name_not_null` `NOT NULL name`
- `payroll_calendars_non_working_day_rule_not_null` `NOT NULL non_working_day_rule`
- `payroll_calendars_payment_day_not_null` `NOT NULL payment_day`
- `payroll_calendars_start_date_not_null` `NOT NULL start_date`
- `payroll_calendars_status_not_null` `NOT NULL status`
- `payroll_calendars_updated_at_not_null` `NOT NULL updated_at`
- `payroll_calendars_version_not_null` `NOT NULL version`

## `payroll_overtime_requests`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('payroll_overtime_requests_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `manager_employee_id` | `int4` | yes |  |
| `work_date` | `date` | no |  |
| `requested_minutes` | `int4` | no |  |
| `reason` | `text` | no |  |
| `status` | `varchar` | no | `'PENDING_MANAGER'::character varying` |
| `manager_comments` | `text` | yes |  |
| `manager_decided_by_company_user_id` | `int4` | yes |  |
| `manager_decided_at` | `timestamptz` | yes |  |
| `hr_comments` | `text` | yes |  |
| `hr_decided_by_company_user_id` | `int4` | yes |  |
| `hr_decided_at` | `timestamptz` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `CHK_payroll_overtime_request_minutes` `CHECK (requested_minutes >= 1 AND requested_minutes <= 1440)`
- `payroll_overtime_requests_company_id_not_null` `NOT NULL company_id`
- `payroll_overtime_requests_created_at_not_null` `NOT NULL created_at`
- `payroll_overtime_requests_employee_id_not_null` `NOT NULL employee_id`
- `payroll_overtime_requests_id_not_null` `NOT NULL id`
- `payroll_overtime_requests_pkey` `PRIMARY KEY (id)`
- `payroll_overtime_requests_reason_not_null` `NOT NULL reason`
- `payroll_overtime_requests_requested_minutes_not_null` `NOT NULL requested_minutes`
- `payroll_overtime_requests_status_not_null` `NOT NULL status`
- `payroll_overtime_requests_updated_at_not_null` `NOT NULL updated_at`
- `payroll_overtime_requests_work_date_not_null` `NOT NULL work_date`

### Additional indexes

- `IDX_payroll_overtime_request_company_status` `CREATE INDEX "IDX_payroll_overtime_request_company_status" ON public.payroll_overtime_requests USING btree (company_id, status)`
- `IDX_payroll_overtime_request_manager_status` `CREATE INDEX "IDX_payroll_overtime_request_manager_status" ON public.payroll_overtime_requests USING btree (company_id, manager_employee_id, status)`
- `UQ_payroll_overtime_request_active_date` `CREATE UNIQUE INDEX "UQ_payroll_overtime_request_active_date" ON public.payroll_overtime_requests USING btree (company_id, employee_id, work_date) WHERE ((status)::text <> 'REJECTED'::text)`

## `payroll_periods`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('payroll_periods_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `calendar_id` | `int4` | no |  |
| `sequence` | `int2` | no |  |
| `code` | `varchar` | no |  |
| `name` | `varchar` | no |  |
| `start_date` | `date` | no |  |
| `end_date` | `date` | no |  |
| `cutoff_date` | `date` | no |  |
| `payment_date` | `date` | no |  |
| `status` | `varchar` | no | `'SCHEDULED'::character varying` |
| `created_at` | `timestamptz` | no | `now()` |
| `updated_at` | `timestamptz` | no | `now()` |
| `opened_at` | `timestamptz` | yes |  |
| `opened_by_company_user_id` | `int4` | yes |  |
| `readiness_snapshot` | `jsonb` | yes |  |
| `version` | `int4` | no |  |
| `date_adjustments` | `jsonb` | no | `'[]'::jsonb` |
| `nominal_payment_day` | `int2` | yes |  |
| `nominal_cutoff_day` | `int2` | yes |  |
| `dates_overridden` | `bool` | no | `false` |
| `override_reason` | `text` | yes |  |
| `overridden_by_company_user_id` | `int4` | yes |  |
| `overridden_at` | `timestamptz` | yes |  |
| `report_movements` | `jsonb` | no | `'[]'::jsonb` |

### Constraints

- `CHK_payroll_period_dates` `CHECK (end_date >= start_date)`
- `FK_31b009aa341c9a3a198f47fe1ac` `FOREIGN KEY (calendar_id) REFERENCES payroll_calendars(id) ON DELETE CASCADE`
- `PK_2afd9a853dd55d80ef644b74358` `PRIMARY KEY (id)`
- `UQ_payroll_period_code` `UNIQUE (company_id, calendar_id, code)`
- `UQ_payroll_period_sequence` `UNIQUE (calendar_id, sequence)`
- `payroll_periods_calendar_id_not_null` `NOT NULL calendar_id`
- `payroll_periods_code_not_null` `NOT NULL code`
- `payroll_periods_company_id_not_null` `NOT NULL company_id`
- `payroll_periods_created_at_not_null` `NOT NULL created_at`
- `payroll_periods_cutoff_date_not_null` `NOT NULL cutoff_date`
- `payroll_periods_date_adjustments_not_null` `NOT NULL date_adjustments`
- `payroll_periods_dates_overridden_not_null` `NOT NULL dates_overridden`
- `payroll_periods_end_date_not_null` `NOT NULL end_date`
- `payroll_periods_id_not_null` `NOT NULL id`
- `payroll_periods_name_not_null` `NOT NULL name`
- `payroll_periods_payment_date_not_null` `NOT NULL payment_date`
- `payroll_periods_report_movements_not_null` `NOT NULL report_movements`
- `payroll_periods_sequence_not_null` `NOT NULL sequence`
- `payroll_periods_start_date_not_null` `NOT NULL start_date`
- `payroll_periods_status_not_null` `NOT NULL status`
- `payroll_periods_updated_at_not_null` `NOT NULL updated_at`
- `payroll_periods_version_not_null` `NOT NULL version`
- `uq_wage_adjustment_period_company` `UNIQUE (company_id, id)`

### Additional indexes

- `IDX_payroll_period_company_calendar_sequence` `CREATE INDEX "IDX_payroll_period_company_calendar_sequence" ON public.payroll_periods USING btree (company_id, calendar_id, sequence DESC)`
- `IDX_payroll_period_company_dates` `CREATE INDEX "IDX_payroll_period_company_dates" ON public.payroll_periods USING btree (company_id, start_date, end_date)`

## `report_schedules`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('report_schedules_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `template_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `schedule_type` | `report_schedule_type_enum` | no |  |
| `execution_time` | `time` | yes |  |
| `day_of_month` | `int4` | yes |  |
| `timezone` | `varchar` | no | `'Africa/Dar_es_Salaam'::character varying` |
| `start_date` | `date` | yes |  |
| `end_date` | `date` | yes |  |
| `one_time_run_at` | `timestamp` | yes |  |
| `cron_expression` | `varchar` | yes |  |
| `misfire_handling` | `report_schedule_misfire_handling_enum` | no | `'SKIP'::report_schedule_misfire_handling_enum` |
| `max_retry_attempts` | `int4` | no | `3` |
| `is_active` | `bool` | no | `false` |
| `paused_at` | `timestamp` | yes |  |
| `last_run_at` | `timestamp` | yes |  |
| `next_run_at` | `timestamp` | yes |  |
| `created_by_company_user_id` | `int4` | yes |  |
| `updated_by_company_user_id` | `int4` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_15250e9360151fb3f2681b8c6ed` `FOREIGN KEY (updated_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_75329eb8560af69b7aaf46bff35` `FOREIGN KEY (created_by_company_user_id) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_78272b30b98562e2e67b1c47434` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_b721afa8c391a6d226899b62388` `FOREIGN KEY (template_id) REFERENCES report_templates(id) ON DELETE CASCADE`
- `PK_603f9cdaaf4c1193d7399c1e79c` `PRIMARY KEY (id)`
- `report_schedules_company_id_not_null` `NOT NULL company_id`
- `report_schedules_created_at_not_null` `NOT NULL created_at`
- `report_schedules_id_not_null` `NOT NULL id`
- `report_schedules_is_active_not_null` `NOT NULL is_active`
- `report_schedules_max_retry_attempts_not_null` `NOT NULL max_retry_attempts`
- `report_schedules_misfire_handling_not_null` `NOT NULL misfire_handling`
- `report_schedules_name_not_null` `NOT NULL name`
- `report_schedules_schedule_type_not_null` `NOT NULL schedule_type`
- `report_schedules_template_id_not_null` `NOT NULL template_id`
- `report_schedules_timezone_not_null` `NOT NULL timezone`
- `report_schedules_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_report_schedules_company_active_next_run` `CREATE INDEX "IDX_report_schedules_company_active_next_run" ON public.report_schedules USING btree (company_id, is_active, next_run_at)`
- `IDX_report_schedules_company_id` `CREATE INDEX "IDX_report_schedules_company_id" ON public.report_schedules USING btree (company_id)`
- `IDX_report_schedules_next_run_at` `CREATE INDEX "IDX_report_schedules_next_run_at" ON public.report_schedules USING btree (next_run_at)`
- `IDX_report_schedules_template_id` `CREATE INDEX "IDX_report_schedules_template_id" ON public.report_schedules USING btree (template_id)`
- `IDX_report_schedules_type` `CREATE INDEX "IDX_report_schedules_type" ON public.report_schedules USING btree (schedule_type)`
- `UQ_report_schedules_company_name` `CREATE UNIQUE INDEX "UQ_report_schedules_company_name" ON public.report_schedules USING btree (company_id, name)`

## `shift_assignments`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('shift_assignments_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `shift_id` | `int4` | no |  |
| `effective_from` | `date` | no |  |
| `effective_to` | `date` | yes |  |
| `rotation_group_id` | `int4` | yes |  |
| `is_primary` | `bool` | no | `false` |
| `status` | `shift_assignments_status_enum` | no | `'ACTIVE'::shift_assignments_status_enum` |
| `assigned_by` | `int4` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_5e833f28fbf459e626b71aa09d3` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_872c8ae74d3de63160e5eca5fcb` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_979ea53ee3d75eb55042100cd28` `FOREIGN KEY (rotation_group_id) REFERENCES shift_rotation_groups(id) ON DELETE SET NULL`
- `FK_ca6a55c42eba9ad6dc333df0ff3` `FOREIGN KEY (assigned_by) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_fe59c463f888b8ee0da19404b14` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE CASCADE`
- `PK_7a78d24f38deedd9fe0ea19685c` `PRIMARY KEY (id)`
- `shift_assignments_company_id_not_null` `NOT NULL company_id`
- `shift_assignments_created_at_not_null` `NOT NULL created_at`
- `shift_assignments_effective_from_not_null` `NOT NULL effective_from`
- `shift_assignments_employee_id_not_null` `NOT NULL employee_id`
- `shift_assignments_id_not_null` `NOT NULL id`
- `shift_assignments_is_primary_not_null` `NOT NULL is_primary`
- `shift_assignments_shift_id_not_null` `NOT NULL shift_id`
- `shift_assignments_status_not_null` `NOT NULL status`
- `shift_assignments_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_shift_assignments_company_employee_status_from` `CREATE INDEX "IDX_shift_assignments_company_employee_status_from" ON public.shift_assignments USING btree (company_id, employee_id, status, effective_from)`
- `IDX_shift_assignments_company_id` `CREATE INDEX "IDX_shift_assignments_company_id" ON public.shift_assignments USING btree (company_id)`
- `IDX_shift_assignments_employee_id` `CREATE INDEX "IDX_shift_assignments_employee_id" ON public.shift_assignments USING btree (employee_id)`
- `IDX_shift_assignments_rotation_group_id` `CREATE INDEX "IDX_shift_assignments_rotation_group_id" ON public.shift_assignments USING btree (rotation_group_id)`
- `IDX_shift_assignments_shift_id` `CREATE INDEX "IDX_shift_assignments_shift_id" ON public.shift_assignments USING btree (shift_id)`
- `IDX_shift_assignments_status` `CREATE INDEX "IDX_shift_assignments_status" ON public.shift_assignments USING btree (status)`

## `shift_breaks`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('shift_breaks_id_seq'::regclass)` |
| `shift_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `break_type` | `shift_breaks_break_type_enum` | no |  |
| `start_time` | `time` | no |  |
| `end_time` | `time` | no |  |
| `duration_minutes` | `int4` | no | `0` |
| `is_paid` | `bool` | no | `false` |
| `is_flexible` | `bool` | no | `false` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_f4349d2a938a146ccb4877b73dc` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE CASCADE`
- `PK_6deef46fb435950eea74ac5c7c1` `PRIMARY KEY (id)`
- `shift_breaks_break_type_not_null` `NOT NULL break_type`
- `shift_breaks_created_at_not_null` `NOT NULL created_at`
- `shift_breaks_duration_minutes_not_null` `NOT NULL duration_minutes`
- `shift_breaks_end_time_not_null` `NOT NULL end_time`
- `shift_breaks_id_not_null` `NOT NULL id`
- `shift_breaks_is_flexible_not_null` `NOT NULL is_flexible`
- `shift_breaks_is_paid_not_null` `NOT NULL is_paid`
- `shift_breaks_name_not_null` `NOT NULL name`
- `shift_breaks_shift_id_not_null` `NOT NULL shift_id`
- `shift_breaks_start_time_not_null` `NOT NULL start_time`
- `shift_breaks_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_shift_breaks_shift_id` `CREATE INDEX "IDX_shift_breaks_shift_id" ON public.shift_breaks USING btree (shift_id)`

## `shift_rotation_groups`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('shift_rotation_groups_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `code` | `varchar` | no |  |
| `cycle_days` | `int4` | no |  |
| `description` | `text` | yes |  |
| `status` | `shift_rotation_groups_status_enum` | no | `'ACTIVE'::shift_rotation_groups_status_enum` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_ed11d637c8f6913347d6d5cf004` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_8556bfb71187995c11e6e5bf4e7` `PRIMARY KEY (id)`
- `shift_rotation_groups_code_not_null` `NOT NULL code`
- `shift_rotation_groups_company_id_not_null` `NOT NULL company_id`
- `shift_rotation_groups_created_at_not_null` `NOT NULL created_at`
- `shift_rotation_groups_cycle_days_not_null` `NOT NULL cycle_days`
- `shift_rotation_groups_id_not_null` `NOT NULL id`
- `shift_rotation_groups_name_not_null` `NOT NULL name`
- `shift_rotation_groups_status_not_null` `NOT NULL status`
- `shift_rotation_groups_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_shift_rotation_groups_company_id` `CREATE INDEX "IDX_shift_rotation_groups_company_id" ON public.shift_rotation_groups USING btree (company_id)`
- `IDX_shift_rotation_groups_status` `CREATE INDEX "IDX_shift_rotation_groups_status" ON public.shift_rotation_groups USING btree (status)`
- `UQ_shift_rotation_groups_company_code` `CREATE UNIQUE INDEX "UQ_shift_rotation_groups_company_code" ON public.shift_rotation_groups USING btree (company_id, code)`
- `UQ_shift_rotation_groups_company_name` `CREATE UNIQUE INDEX "UQ_shift_rotation_groups_company_name" ON public.shift_rotation_groups USING btree (company_id, name)`

## `shift_rotation_rules`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('shift_rotation_rules_id_seq'::regclass)` |
| `rotation_group_id` | `int4` | no |  |
| `shift_id` | `int4` | yes |  |
| `day_index` | `int4` | no |  |
| `is_off_day` | `bool` | no | `false` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_37845cc20ea29c383b2a60eec98` `FOREIGN KEY (rotation_group_id) REFERENCES shift_rotation_groups(id) ON DELETE CASCADE`
- `FK_eaa64ebfa53763e92fc0bb976e9` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `PK_6699047479d5ddda194bbeb0322` `PRIMARY KEY (id)`
- `shift_rotation_rules_created_at_not_null` `NOT NULL created_at`
- `shift_rotation_rules_day_index_not_null` `NOT NULL day_index`
- `shift_rotation_rules_id_not_null` `NOT NULL id`
- `shift_rotation_rules_is_off_day_not_null` `NOT NULL is_off_day`
- `shift_rotation_rules_rotation_group_id_not_null` `NOT NULL rotation_group_id`
- `shift_rotation_rules_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_shift_rotation_rules_rotation_group_id` `CREATE INDEX "IDX_shift_rotation_rules_rotation_group_id" ON public.shift_rotation_rules USING btree (rotation_group_id)`
- `IDX_shift_rotation_rules_shift_id` `CREATE INDEX "IDX_shift_rotation_rules_shift_id" ON public.shift_rotation_rules USING btree (shift_id)`
- `UQ_shift_rotation_rules_group_day` `CREATE UNIQUE INDEX "UQ_shift_rotation_rules_group_day" ON public.shift_rotation_rules USING btree (rotation_group_id, day_index)`

## `shift_schedules`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('shift_schedules_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `employee_id` | `int4` | no |  |
| `shift_id` | `int4` | yes |  |
| `schedule_date` | `date` | no |  |
| `effective_from` | `date` | no |  |
| `effective_to` | `date` | yes |  |
| `generated_from_rotation` | `bool` | no | `false` |
| `override_shift_id` | `int4` | yes |  |
| `holiday_id` | `int4` | yes |  |
| `is_off_day` | `bool` | no | `false` |
| `assigned_by` | `int4` | yes |  |
| `remarks` | `text` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_20e173b8ca93238c78f26d2fc68` `FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`
- `FK_229850edcae5528ea1540aa0b90` `FOREIGN KEY (holiday_id) REFERENCES attendance_holidays(id) ON DELETE SET NULL`
- `FK_26118ed01fd2856d48f3ee8bd5e` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `FK_36331ffc3e915b3672af262784a` `FOREIGN KEY (assigned_by) REFERENCES company_users(id) ON DELETE SET NULL`
- `FK_45ee284953d019b9484c7565ddd` `FOREIGN KEY (override_shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `FK_53a81648abb3681db9ed3694cb9` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `PK_ace9da77d77775e7e806f0bad99` `PRIMARY KEY (id)`
- `shift_schedules_company_id_not_null` `NOT NULL company_id`
- `shift_schedules_created_at_not_null` `NOT NULL created_at`
- `shift_schedules_effective_from_not_null` `NOT NULL effective_from`
- `shift_schedules_employee_id_not_null` `NOT NULL employee_id`
- `shift_schedules_generated_from_rotation_not_null` `NOT NULL generated_from_rotation`
- `shift_schedules_id_not_null` `NOT NULL id`
- `shift_schedules_is_off_day_not_null` `NOT NULL is_off_day`
- `shift_schedules_schedule_date_not_null` `NOT NULL schedule_date`
- `shift_schedules_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_shift_schedules_company_employee_from` `CREATE INDEX "IDX_shift_schedules_company_employee_from" ON public.shift_schedules USING btree (company_id, employee_id, effective_from)`
- `IDX_shift_schedules_company_id` `CREATE INDEX "IDX_shift_schedules_company_id" ON public.shift_schedules USING btree (company_id)`
- `IDX_shift_schedules_effective_from` `CREATE INDEX "IDX_shift_schedules_effective_from" ON public.shift_schedules USING btree (effective_from)`
- `IDX_shift_schedules_effective_to` `CREATE INDEX "IDX_shift_schedules_effective_to" ON public.shift_schedules USING btree (effective_to)`
- `IDX_shift_schedules_employee_id` `CREATE INDEX "IDX_shift_schedules_employee_id" ON public.shift_schedules USING btree (employee_id)`
- `IDX_shift_schedules_holiday_id` `CREATE INDEX "IDX_shift_schedules_holiday_id" ON public.shift_schedules USING btree (holiday_id)`
- `IDX_shift_schedules_override_shift_id` `CREATE INDEX "IDX_shift_schedules_override_shift_id" ON public.shift_schedules USING btree (override_shift_id)`
- `IDX_shift_schedules_schedule_date` `CREATE INDEX "IDX_shift_schedules_schedule_date" ON public.shift_schedules USING btree (schedule_date)`
- `IDX_shift_schedules_shift_id` `CREATE INDEX "IDX_shift_schedules_shift_id" ON public.shift_schedules USING btree (shift_id)`

## `timetable_day_shift_options`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('timetable_day_shift_options_id_seq'::regclass)` |
| `timetable_day_id` | `int4` | no |  |
| `shift_id` | `int4` | no |  |
| `priority_order` | `int4` | no | `0` |
| `max_employees` | `int4` | yes |  |
| `is_primary` | `bool` | no | `false` |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_timetable_day_shift_options_day` `FOREIGN KEY (timetable_day_id) REFERENCES timetable_days(id) ON DELETE CASCADE`
- `FK_timetable_day_shift_options_shift` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE CASCADE`
- `PK_timetable_day_shift_options` `PRIMARY KEY (id)`
- `timetable_day_shift_options_created_at_not_null` `NOT NULL created_at`
- `timetable_day_shift_options_id_not_null` `NOT NULL id`
- `timetable_day_shift_options_is_primary_not_null` `NOT NULL is_primary`
- `timetable_day_shift_options_priority_order_not_null` `NOT NULL priority_order`
- `timetable_day_shift_options_shift_id_not_null` `NOT NULL shift_id`
- `timetable_day_shift_options_timetable_day_id_not_null` `NOT NULL timetable_day_id`
- `timetable_day_shift_options_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_timetable_day_shift_options_day_priority` `CREATE INDEX "IDX_timetable_day_shift_options_day_priority" ON public.timetable_day_shift_options USING btree (timetable_day_id, priority_order)`
- `UQ_timetable_day_shift_option` `CREATE UNIQUE INDEX "UQ_timetable_day_shift_option" ON public.timetable_day_shift_options USING btree (timetable_day_id, shift_id)`
- `UQ_timetable_day_shift_options_primary` `CREATE UNIQUE INDEX "UQ_timetable_day_shift_options_primary" ON public.timetable_day_shift_options USING btree (timetable_day_id) WHERE (is_primary = true)`

## `timetable_days`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('timetable_days_id_seq'::regclass)` |
| `timetable_id` | `int4` | no |  |
| `day_of_week` | `int2` | no |  |
| `is_working_day` | `bool` | no | `true` |
| `default_shift_id` | `int4` | yes |  |
| `minimum_work_minutes` | `int4` | no | `0` |
| `expected_check_in_time` | `time` | yes |  |
| `expected_check_out_time` | `time` | yes |  |
| `allow_flexible_time` | `bool` | no | `false` |
| `flexible_start_from` | `time` | yes |  |
| `flexible_start_to` | `time` | yes |  |
| `overtime_allowed` | `bool` | no | `false` |
| `break_required` | `bool` | no | `false` |
| `break_minutes` | `int4` | no | `0` |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_1e2129bf437fcdf5a1764080abc` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE CASCADE`
- `FK_5b6af668e10a40f4156740a1039` `FOREIGN KEY (default_shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `PK_6ef0ad21d2c147e387de637b619` `PRIMARY KEY (id)`
- `timetable_days_allow_flexible_time_not_null` `NOT NULL allow_flexible_time`
- `timetable_days_break_minutes_not_null` `NOT NULL break_minutes`
- `timetable_days_break_required_not_null` `NOT NULL break_required`
- `timetable_days_created_at_not_null` `NOT NULL created_at`
- `timetable_days_day_of_week_not_null` `NOT NULL day_of_week`
- `timetable_days_id_not_null` `NOT NULL id`
- `timetable_days_is_working_day_not_null` `NOT NULL is_working_day`
- `timetable_days_minimum_work_minutes_not_null` `NOT NULL minimum_work_minutes`
- `timetable_days_overtime_allowed_not_null` `NOT NULL overtime_allowed`
- `timetable_days_timetable_id_not_null` `NOT NULL timetable_id`

### Additional indexes

- `IDX_timetable_days_default_shift_id` `CREATE INDEX "IDX_timetable_days_default_shift_id" ON public.timetable_days USING btree (default_shift_id)`
- `IDX_timetable_days_timetable_id` `CREATE INDEX "IDX_timetable_days_timetable_id" ON public.timetable_days USING btree (timetable_id)`
- `UQ_timetable_days_timetable_day` `CREATE UNIQUE INDEX "UQ_timetable_days_timetable_day" ON public.timetable_days USING btree (timetable_id, day_of_week)`

## `timetable_holiday_rules`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('timetable_holiday_rules_id_seq'::regclass)` |
| `timetable_id` | `int4` | no |  |
| `holiday_group_id` | `int4` | no |  |
| `action_type` | `timetable_holiday_rules_action_type_enum` | no |  |
| `apply_overtime_rules` | `bool` | no | `false` |
| `auto_mark_offday` | `bool` | no | `true` |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_20903afcd9e1a36823524192278` `FOREIGN KEY (holiday_group_id) REFERENCES holiday_groups(id) ON DELETE CASCADE`
- `FK_696cfbf7e1f79966320abdc354e` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE CASCADE`
- `PK_0efbec0b18650e8ef2d5913e5ed` `PRIMARY KEY (id)`
- `timetable_holiday_rules_action_type_not_null` `NOT NULL action_type`
- `timetable_holiday_rules_apply_overtime_rules_not_null` `NOT NULL apply_overtime_rules`
- `timetable_holiday_rules_auto_mark_offday_not_null` `NOT NULL auto_mark_offday`
- `timetable_holiday_rules_created_at_not_null` `NOT NULL created_at`
- `timetable_holiday_rules_holiday_group_id_not_null` `NOT NULL holiday_group_id`
- `timetable_holiday_rules_id_not_null` `NOT NULL id`
- `timetable_holiday_rules_timetable_id_not_null` `NOT NULL timetable_id`

### Additional indexes

- `IDX_timetable_holiday_rules_holiday_group_id` `CREATE INDEX "IDX_timetable_holiday_rules_holiday_group_id" ON public.timetable_holiday_rules USING btree (holiday_group_id)`
- `IDX_timetable_holiday_rules_timetable_id` `CREATE INDEX "IDX_timetable_holiday_rules_timetable_id" ON public.timetable_holiday_rules USING btree (timetable_id)`
- `UQ_timetable_holiday_rules_timetable_group` `CREATE UNIQUE INDEX "UQ_timetable_holiday_rules_timetable_group" ON public.timetable_holiday_rules USING btree (timetable_id, holiday_group_id)`

## `timetable_rotation_rules`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('timetable_rotation_rules_id_seq'::regclass)` |
| `rotation_id` | `int4` | no |  |
| `day_index` | `int4` | no |  |
| `shift_id` | `int4` | yes |  |
| `is_off_day` | `bool` | no | `false` |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_0962adaf3fc46db4df3338d518d` `FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL`
- `FK_4dcbb2c9fc65df40ed481130cec` `FOREIGN KEY (rotation_id) REFERENCES timetable_rotations(id) ON DELETE CASCADE`
- `PK_ecdf76145198d4b887cfa0fb588` `PRIMARY KEY (id)`
- `timetable_rotation_rules_created_at_not_null` `NOT NULL created_at`
- `timetable_rotation_rules_day_index_not_null` `NOT NULL day_index`
- `timetable_rotation_rules_id_not_null` `NOT NULL id`
- `timetable_rotation_rules_is_off_day_not_null` `NOT NULL is_off_day`
- `timetable_rotation_rules_rotation_id_not_null` `NOT NULL rotation_id`

### Additional indexes

- `IDX_timetable_rotation_rules_rotation_id` `CREATE INDEX "IDX_timetable_rotation_rules_rotation_id" ON public.timetable_rotation_rules USING btree (rotation_id)`
- `IDX_timetable_rotation_rules_shift_id` `CREATE INDEX "IDX_timetable_rotation_rules_shift_id" ON public.timetable_rotation_rules USING btree (shift_id)`
- `UQ_timetable_rotation_rules_rotation_day` `CREATE UNIQUE INDEX "UQ_timetable_rotation_rules_rotation_day" ON public.timetable_rotation_rules USING btree (rotation_id, day_index)`

## `timetable_rotations`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('timetable_rotations_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `timetable_id` | `int4` | no |  |
| `name` | `varchar` | no |  |
| `cycle_days` | `int4` | no |  |
| `description` | `text` | yes |  |
| `status` | `timetable_rotations_status_enum` | no | `'ACTIVE'::timetable_rotations_status_enum` |
| `created_at` | `timestamp` | no | `now()` |

### Constraints

- `FK_4c68c85ce63f3f82d61364d350d` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_b6d06cb3b96aa541f6d2aa4a2ca` `FOREIGN KEY (timetable_id) REFERENCES timetables(id) ON DELETE CASCADE`
- `PK_c7aa8f958ede1228300f2db226b` `PRIMARY KEY (id)`
- `timetable_rotations_company_id_not_null` `NOT NULL company_id`
- `timetable_rotations_created_at_not_null` `NOT NULL created_at`
- `timetable_rotations_cycle_days_not_null` `NOT NULL cycle_days`
- `timetable_rotations_id_not_null` `NOT NULL id`
- `timetable_rotations_name_not_null` `NOT NULL name`
- `timetable_rotations_status_not_null` `NOT NULL status`
- `timetable_rotations_timetable_id_not_null` `NOT NULL timetable_id`

### Additional indexes

- `IDX_timetable_rotations_company_id` `CREATE INDEX "IDX_timetable_rotations_company_id" ON public.timetable_rotations USING btree (company_id)`
- `IDX_timetable_rotations_status` `CREATE INDEX "IDX_timetable_rotations_status" ON public.timetable_rotations USING btree (status)`
- `IDX_timetable_rotations_timetable_id` `CREATE INDEX "IDX_timetable_rotations_timetable_id" ON public.timetable_rotations USING btree (timetable_id)`
- `UQ_timetable_rotations_timetable_name` `CREATE UNIQUE INDEX "UQ_timetable_rotations_timetable_name" ON public.timetable_rotations USING btree (timetable_id, name)`

## `timetables`

| Column | PostgreSQL type | Nullable | Default |
| --- | --- | --- | --- |
| `id` | `int4` | no | `nextval('timetables_id_seq'::regclass)` |
| `company_id` | `int4` | no |  |
| `branch_id` | `int4` | yes |  |
| `name` | `varchar` | no |  |
| `code` | `varchar` | no |  |
| `description` | `text` | yes |  |
| `timetable_type` | `timetables_timetable_type_enum` | no |  |
| `timezone` | `varchar` | no |  |
| `is_default` | `bool` | no | `false` |
| `late_after_minutes` | `int4` | no | `0` |
| `half_day_after_minutes` | `int4` | no | `0` |
| `absent_after_minutes` | `int4` | no | `0` |
| `allow_early_checkin` | `bool` | no | `true` |
| `allow_late_checkout` | `bool` | no | `true` |
| `auto_absent_if_no_checkin` | `bool` | no | `true` |
| `max_overtime_minutes` | `int4` | no | `0` |
| `status` | `timetables_status_enum` | no | `'ACTIVE'::timetables_status_enum` |
| `created_by` | `int4` | yes |  |
| `created_at` | `timestamp` | no | `now()` |
| `updated_at` | `timestamp` | no | `now()` |
| `deleted_at` | `timestamp` | yes |  |

### Constraints

- `FK_01a3cf98edbabd5d8f0a04e5a11` `FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`
- `FK_a34aa165df75f4cf3e426f875bc` `FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`
- `FK_c4a596c34eae12d91d148ee22c8` `FOREIGN KEY (created_by) REFERENCES company_users(id) ON DELETE SET NULL`
- `PK_9dd7e50645bff59e9ac5b4725c0` `PRIMARY KEY (id)`
- `timetable_company_identity` `UNIQUE (company_id, id)`
- `timetables_absent_after_minutes_not_null` `NOT NULL absent_after_minutes`
- `timetables_allow_early_checkin_not_null` `NOT NULL allow_early_checkin`
- `timetables_allow_late_checkout_not_null` `NOT NULL allow_late_checkout`
- `timetables_auto_absent_if_no_checkin_not_null` `NOT NULL auto_absent_if_no_checkin`
- `timetables_code_not_null` `NOT NULL code`
- `timetables_company_id_not_null` `NOT NULL company_id`
- `timetables_created_at_not_null` `NOT NULL created_at`
- `timetables_half_day_after_minutes_not_null` `NOT NULL half_day_after_minutes`
- `timetables_id_not_null` `NOT NULL id`
- `timetables_is_default_not_null` `NOT NULL is_default`
- `timetables_late_after_minutes_not_null` `NOT NULL late_after_minutes`
- `timetables_max_overtime_minutes_not_null` `NOT NULL max_overtime_minutes`
- `timetables_name_not_null` `NOT NULL name`
- `timetables_status_not_null` `NOT NULL status`
- `timetables_timetable_type_not_null` `NOT NULL timetable_type`
- `timetables_timezone_not_null` `NOT NULL timezone`
- `timetables_updated_at_not_null` `NOT NULL updated_at`

### Additional indexes

- `IDX_timetables_branch_id` `CREATE INDEX "IDX_timetables_branch_id" ON public.timetables USING btree (branch_id)`
- `IDX_timetables_company_id` `CREATE INDEX "IDX_timetables_company_id" ON public.timetables USING btree (company_id)`
- `IDX_timetables_default` `CREATE INDEX "IDX_timetables_default" ON public.timetables USING btree (company_id, is_default)`
- `IDX_timetables_status` `CREATE INDEX "IDX_timetables_status" ON public.timetables USING btree (status)`
- `UQ_timetables_company_code` `CREATE UNIQUE INDEX "UQ_timetables_company_code" ON public.timetables USING btree (company_id, code)`
- `UQ_timetables_company_name` `CREATE UNIQUE INDEX "UQ_timetables_company_name" ON public.timetables USING btree (company_id, name)`
