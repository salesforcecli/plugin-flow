# summary

Export the definition of one flow version to an XML file.

# description

Write <flow>.flow-meta.xml without a project or manifest. The command exports the active version by default, or the latest version if the flow has no active version. Use --version-number to select a specific version.

The command verifies the version returned by the Metadata API before writing the file. Use --overwrite to replace an existing file. This command leaves source tracking unchanged.

# examples

- Export the active version to the current directory:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Account_Onboarding

- Export a specific version and replace an existing file:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Account_Onboarding --version-number 11 --output-dir exports --overwrite

- Export a flow in a pipeline and return JSON:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Account_Onboarding -d exports --json

# flags.flow.summary

API name of the flow to export.

# flags.version-number.summary

Version number to export. Defaults to the active version, or the latest if none is active.

# flags.output-dir.summary

Directory to write the file to. The command creates the directory if needed.

# flags.overwrite.summary

Replace the output file if it exists.

# active

%s (active version %s) exported from %s to %s.

# latest

%s (latest version %s) exported from %s to %s. The flow has no active version.

# explicit

%s (version %s) exported from %s to %s.

# error.exists

The file %s already exists.

# error.exists.actions

Use --overwrite to replace the file or --output-dir to choose a different directory.

# error.write

The command can't write the flow file to %s.

# error.write.actions

Check the directory permissions and use a regular file as the destination.

# warning.cleanup

Couldn't remove temporary export directory %s. Check it for a copy of the flow XML.
