# sky-type

A 3D typing game: ships fly in at the keys of a keyboard, and pressing a ship's key shoots it.

## Language

**Stage**:
Where the game is as a whole: **Title**, **Flying**, **Paused**, **Ending** or **Results**.
_Avoid_: Phase (the typing rules' own, narrower state), mode, screen

**Title**:
The stage before the first launch.

**Flying**:
The stage in which the level is typed, from launch to the last shot.

**Paused**:
**Flying** or the **Ending**, held still until the player resumes.

**Ending**:
The stage between the last shot and the **Results**: the climb out of the city into space.
_Avoid_: Finale, outro, and "flight" where it could be read as **Flying**

**Results**:
The stage that reports how the level was typed, until the player flies again.
