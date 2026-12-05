// Writes Access (Jet 4, Access 2000) .bds files from the dump made by
// dumpFixture.ts, using Jackcess. Run through ./make.sh.
import com.healthmarketscience.jackcess.*;
import java.io.File;
import java.nio.file.*;
import java.time.LocalDate;
import java.util.*;

public class MakeBusyFixture {
  public static void main(String[] args) throws Exception {
    List<String> lines = Files.readAllLines(Paths.get(args[0]));
    File outDir = new File(args[1]);
    Database db = null;
    Table table = null;
    String[] types = null;
    for (String line : lines) {
      String[] parts = line.split("\t", -1);
      switch (parts[0]) {
        case "FILE":
          if (db != null) db.close();
          File file = new File(outDir, parts[1]);
          file.delete();
          db = new DatabaseBuilder(file)
              .setFileFormat(Database.FileFormat.V2000)
              .create();
          db.setDateTimeType(DateTimeType.LOCAL_DATE_TIME);
          break;
        case "TABLE":
          table = null;
          types = null;
          tableName = parts[1];
          break;
        case "COLS":
          TableBuilder builder = new TableBuilder(tableName);
          types = new String[parts.length - 1];
          for (int i = 1; i < parts.length; i++) {
            String[] nt = parts[i].split(":");
            types[i - 1] = nt[1];
            DataType type = switch (nt[1]) {
              case "LONG" -> DataType.LONG;
              case "DOUBLE" -> DataType.DOUBLE;
              case "DATE" -> DataType.SHORT_DATE_TIME;
              default -> DataType.TEXT;
            };
            builder.addColumn(new ColumnBuilder(nt[0], type));
          }
          table = builder.toTable(db);
          break;
        case "ROW":
          Object[] row = new Object[parts.length - 1];
          for (int i = 1; i < parts.length; i++) {
            String v = parts[i];
            if (v.equals("\\N")) continue;
            v = v.replace("\\n", "\n").replace("\\t", "\t").replace("\\\\", "\\");
            row[i - 1] = switch (types[i - 1]) {
              case "LONG" -> Integer.valueOf(v);
              case "DOUBLE" -> Double.valueOf(v);
              case "DATE" -> LocalDate.parse(v).atStartOfDay();
              default -> v;
            };
          }
          table.addRow(row);
          break;
      }
    }
    if (db != null) db.close();
  }

  static String tableName;
}
