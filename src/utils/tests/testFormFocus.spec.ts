import { getFormFocusTarget } from 'src/utils/formFocus';
import test from 'tape';

test('form focus moves across fields and skips unavailable fields and rows', (t) => {
  const rows = [[true, false, true], [], [false, true, true]];

  t.deepEqual(
    getFormFocusTarget(rows, { row: 0, field: 0 }, 1),
    { row: 0, field: 2 },
    'forward movement preserves field indexes and skips unavailable fields'
  );
  t.deepEqual(
    getFormFocusTarget(rows, { row: 0, field: 2 }, 1),
    { row: 2, field: 1 },
    'forward movement skips empty rows and finds the next available field'
  );
  t.deepEqual(
    getFormFocusTarget(rows, { row: 2, field: 2 }, -1),
    { row: 2, field: 1 },
    'reverse movement finds the prior available field in the same row'
  );
  t.deepEqual(
    getFormFocusTarget(rows, { row: 2, field: 1 }, -1),
    { row: 0, field: 2 },
    'reverse movement skips empty rows and unavailable fields'
  );
  t.end();
});

test('form focus returns add-row only at the forward end when allowed', (t) => {
  const rows = [
    [true, false],
    [false, true],
  ];
  t.deepEqual(
    getFormFocusTarget(rows, { row: 1, field: 1 }, 1, true),
    'add-row',
    'forward movement at the end offers add-row'
  );
  t.deepEqual(
    getFormFocusTarget(rows, { row: 1, field: 1 }, -1, true),
    { row: 0, field: 0 },
    'reverse movement finds the previous editable field'
  );
  t.equal(
    getFormFocusTarget(rows, { row: 0, field: 0 }, -1, true),
    null,
    'reverse movement at the start remains at the boundary'
  );
  t.equal(
    getFormFocusTarget(rows, { row: 1, field: 1 }, 1),
    null,
    'forward movement at the end remains at the boundary when adding is disabled'
  );
  t.end();
});

test('invalid current positions do not produce a focus target', (t) => {
  const rows = [[true, false], [true]];
  t.equal(
    getFormFocusTarget(rows, { row: -1, field: 0 }, 1),
    null,
    'negative row is invalid'
  );
  t.equal(
    getFormFocusTarget(rows, { row: 0, field: 1 }, 1),
    null,
    'unavailable current field is invalid'
  );
  t.equal(
    getFormFocusTarget(rows, { row: 4, field: 0 }, -1),
    null,
    'out of range row is invalid'
  );
  t.end();
});
