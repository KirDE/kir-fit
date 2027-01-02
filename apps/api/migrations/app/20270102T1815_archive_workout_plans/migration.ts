#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/20d17939b49b5637864beb7de5ccbd1632e65f1a16cd7d0f8c72478480142f65/contract';
import startContract from '../../snapshots/20d17939b49b5637864beb7de5ccbd1632e65f1a16cd7d0f8c72478480142f65/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/bba015ebc0af5ad0f005f63917912314cf57043614bcc6a2db542294c724df39/contract';
import endContract from '../../snapshots/bba015ebc0af5ad0f005f63917912314cf57043614bcc6a2db542294c724df39/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'WorkoutTemplate',
        column: col('archived', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
