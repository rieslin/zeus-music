fn main() {
    // The About section shows the copyright line of tauri.conf.json, which the runtime configuration does not carry
    let conf: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("tauri.conf.json").expect("tauri.conf.json")).expect("tauri.conf.json");
    println!("cargo:rustc-env=ZEUS_COPYRIGHT={}", conf["bundle"]["copyright"].as_str().unwrap_or_default());
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
