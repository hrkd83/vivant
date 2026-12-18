use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::process::ExitCode;

const MAX_SIGNALS: usize = 4096;
const MAX_ID: usize = 64;
const MAX_BYTES: usize = MAX_SIGNALS * (2 * MAX_ID + 2);

fn valid_id(value: &str) -> bool {
    (1..=MAX_ID).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

// The vector preserves first-seen order, independent of hash iteration order.
fn group(input: &str) -> Result<Vec<(&str, Vec<&str>)>, &'static str> {
    let mut groups: Vec<(&str, Vec<&str>)> = Vec::new();
    let mut positions = HashMap::new();
    let mut owners = HashMap::new();
    for (index, row) in input.lines().enumerate() {
        if index >= MAX_SIGNALS {
            return Err("too many signals");
        }
        let (case_id, id) = row.split_once('\t').ok_or("invalid row")?;
        if !valid_id(case_id) || !valid_id(id) {
            return Err("invalid ID");
        }
        if let Some(previous) = owners.insert(id, case_id) {
            if previous != case_id {
                return Err("conflicting case IDs");
            }
            continue;
        }
        let position = positions.entry(case_id).or_insert_with(|| {
            groups.push((case_id, Vec::new()));
            groups.len() - 1
        });
        groups[*position].1.push(id);
    }
    Ok(groups)
}

fn run() -> Result<(), &'static str> {
    let mut input = String::new();
    io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_string(&mut input)
        .map_err(|_| "invalid input")?;
    if input.len() > MAX_BYTES {
        return Err("input too large");
    }
    let groups = group(&input)?;
    let mut output = io::BufWriter::new(io::stdout().lock());
    for (case_id, ids) in groups {
        writeln!(output, "{case_id}\t{}", ids.join("\t")).map_err(|_| "write failed")?;
    }
    output.flush().map_err(|_| "write failed")
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_first_occurrences_in_each_case() {
        assert_eq!(group(""), Ok(vec![]));
        let rows = "INC-22\tEVT-04\nINC-21\tEVT-01\nINC-22\tEVT-04\nINC-22\tEVT-02\n";
        assert_eq!(
            group(rows),
            Ok(vec![("INC-22", vec!["EVT-04", "EVT-02"]), ("INC-21", vec!["EVT-01"])])
        );
        assert_eq!(group("a\t1\nb\t1\n"), Err("conflicting case IDs"));
    }

    #[test]
    fn rejects_bad_rows_and_excess_input() {
        for row in ["a", "a\t", "\t1", "a\t1\tb", "a\t1\n\n", "a\t!"] {
            assert!(group(row).is_err());
        }
        assert!(group(&format!("a\t{}", "x".repeat(MAX_ID + 1))).is_err());
        assert!(group(&"a\t1\n".repeat(MAX_SIGNALS + 1)).is_err());
    }
}
