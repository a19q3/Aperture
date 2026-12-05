import { useMemo, useState } from 'react';
import { shortHash, type Capture } from '@aperture/shared';
import { PageNote } from '../components/PageNote';
import { PlateViewer } from '../components/PlateViewer';
import { Button, Label, Plate, Rule } from '../design';
import { api } from '../lib/api';
import { formatState } from '../lib/format';
import { usePoll } from '../lib/hooks';

/**
 * Frame 6, from the outside — The Record. Every plate any operator has taken
 * with any machine on Aperture, in the order it was taken. A plate is the frame
 * exactly as the machine produced it, the caption the operator wrote, and the
 * instrument state at that instant.
 */
export function FieldNotes() {
  const captures = usePoll(() => api.captures(), 10000, 'captures');
  const devices = usePoll(() => api.devices(), 30000, 'devices');
  const [openPlate, setOpenPlate] = useState<Capture | null>(null);

  const byId = useMemo(() => new Map((devices.data ?? []).map((device) => [device.id, device])), [devices.data]);
  const plates = useMemo(
    () => [...(captures.data ?? [])].sort((a, b) => b.capturedAt - a.capturedAt),
    [captures.data],
  );

  const opened = openPlate ? (byId.get(openPlate.deviceId) ?? null) : null;

  return (
    <div className="page archive-page">
      <div className="shell">
        <header className="observing-title">
          <Label as="p">Observation archive</Label>
          <h1 className="t-display masthead__title">Field notes</h1>
          <p className="t-lead measure">
            {captures.data ? plates.length + (plates.length === 1 ? ' observation' : ' observations') + ' · ' : ''}Frames saved by operators, with the instrument settings at the moment of capture.
          </p>
        </header>

        <Rule weight="ink" />

        {captures.error && !captures.data ? (
          <PageNote label="Field notes" action={<Button onClick={captures.refresh}>Try again</Button>}>
            The server did not answer, so the log could not be read.
          </PageNote>
        ) : captures.loading && !captures.data ? (
          <PageNote label="Field notes">Reading the log.</PageNote>
        ) : plates.length === 0 ? (
          <PageNote
            label="Field notes"
            action={
              <Button variant="primary" to="/">
                Find a machine
              </Button>
            }
          >
            No plates have been taken yet. Take control of a machine and the first one is yours.
          </PageNote>
        ) : (
          <div className="plates">
            {plates.map((capture, index) => {
              const device = byId.get(capture.deviceId);
              return (
                <Plate
                  key={capture.id}
                  capture={capture}
                  imageUrl={api.captureImageUrl(capture.id)}
                  state={formatState(device?.manifest, capture.telemetry, 6)}
                  deviceName={device?.manifest.name ?? shortHash(capture.deviceId, 10, 4)}
                  priority={index === 0}
                  onOpen={() => setOpenPlate(capture)}
                />
              );
            })}
          </div>
        )}
      </div>

      {openPlate ? (
        <PlateViewer
          capture={openPlate}
          imageUrl={api.captureImageUrl(openPlate.id)}
          deviceName={opened?.manifest.name ?? shortHash(openPlate.deviceId, 10, 4)}
          state={formatState(opened?.manifest, openPlate.telemetry, 10)}
          onClose={() => setOpenPlate(null)}
        />
      ) : null}
    </div>
  );
}
