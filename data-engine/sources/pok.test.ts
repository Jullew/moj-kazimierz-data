import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePokEvents } from './pok.js';

test('reads the listed time instead of the day and month, and imports a named side event', () => {
  const events = parsePokEvents(`
    <div class="uagb-modal-wrapper">
      <h2>Kolędowanie na Kazimierzu</h2><p>Sala widowiskowa</p>
      <p>9 grudnia, GODZ.&nbsp;17.00</p>
      <p>Już 9 grudnia 2026 roku zapraszamy. Wieczór rozpocznie się o godzinie 16:30 wernisażem wystawy „Zima w kolorach”.</p>
    </div>`, '2026-12-04T16:00:00Z');
  assert.deepEqual(events.map(({title, startsAt}) => [title, startsAt]), [
    ['Kolędowanie na Kazimierzu', '2026-12-09T17:00:00+01:00'],
    ['Wernisaż wystawy „Zima w kolorach”', '2026-12-09T16:30:00+01:00'],
  ]);
  assert.notEqual(events[0].sourceIds[0], events[1].sourceIds[0]);
});

test('does not import the first day of weekly classes as a standalone event', () => {
  assert.deepEqual(parsePokEvents(`<div class="uagb-modal-wrapper">
    <h2>Joga twarzy</h2><p>zajęcia stałe</p><p>od 5 stycznia, GODZ. 18.00</p>
    </div>`, '2026-12-04T16:00:00Z'), []);
});

test('retains the time range and distinguishes current December from next January', () => {
  const events = parsePokEvents(`
    <div class="uagb-modal-wrapper"><h2>Koncert</h2><p>21 grudnia, godz. 17:00–18:15</p></div>
    <div class="uagb-modal-wrapper"><h2>Festiwal</h2><p>16 stycznia, GODZ. 18.00</p></div>
    `, '2026-12-04T16:00:00Z');
  assert.equal(events[0].startsAt, '2026-12-21T17:00:00+01:00');
  assert.equal(events[0].endsAt, '2026-12-21T18:15:00+01:00');
  assert.equal(events[1].startsAt, '2027-01-16T18:00:00+01:00');
});
