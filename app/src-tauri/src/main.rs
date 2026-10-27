// No console window in any build, so automated checks can run this binary in the background.
#![windows_subsystem = "windows"]

fn main() {
    zeus_music_lib::run()
}
