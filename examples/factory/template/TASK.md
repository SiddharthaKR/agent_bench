# <Short task title>

## Change
<What to add or change, in plain words. Name the file(s) the agents may edit: rtl/top_core.sv and/or board/top.sv.>

## Keep unchanged
<Module and port names, clock, reset polarity, pins, synchronizers, anything the checks rely on.>

## Board facts (with sources)
- Part: <PART> (source: <vendor board file or datasheet>)
- Clock: <frequency and pin> (source: <...>)
- Reset: <polarity, sync/async> (source: <...>)

## Done when
- Simulation: <what checks/top_tb.sv must show>
- Implementation: <timing target, e.g. setup and hold slack not negative at <MHz>>
