import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateStudent,
  useUpdateStudent,
  useGetStudent,
  getGetStudentQueryKey,
  CreateStudentBodyGradeBand,
  CreateStudentBodyStateAssessment,
  type Student,
} from "@/api-generated";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { InputField } from "@/components/input-field";
import { SelectField } from "@/components/select-field";
import { useToast } from "@/hooks/use-toast";
import { extractErrorMessage } from "@/hooks/use-api";
import { Loader2 } from "lucide-react";

const CATEGORICAL_OPTIONS: Record<string, string[]> = {
  TELPAS: ["Beginning", "Intermediate", "Advanced", "Advanced High"],
  NYSESLAT: ["Entering", "Emerging", "Transitioning", "Expanding", "Commanding"],
};

const GRADE_BAND_OPTIONS = Object.values(CreateStudentBodyGradeBand).map((g) => ({
  value: g,
  label: `Grade ${g}`,
}));
const ASSESSMENT_OPTIONS = Object.values(CreateStudentBodyStateAssessment).map((a) => ({
  value: a,
  label: a,
}));

const EMPTY_LEVELS = { listening: "", speaking: "", reading: "", writing: "" };

interface StudentFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teacherId?: string;
  student?: Pick<Student, "id" | "name" | "gradeBand" | "stateAssessment" | "homeLanguage" | "email"> | null;
  onSuccess?: () => void;
}

function formatLevel(value: number | undefined): string {
  return value == null || Number.isNaN(value) ? "" : value.toFixed(1);
}

function levelsMatch(a: string, b: string): boolean {
  if (!a && !b) return true;
  const left = parseFloat(a);
  const right = parseFloat(b);
  if (Number.isNaN(left) || Number.isNaN(right)) return a === b;
  return left === right;
}

export function StudentFormDialog({
  open,
  onOpenChange,
  teacherId,
  student,
  onSuccess,
}: StudentFormDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isEdit = !!student;

  const createStudent = useCreateStudent();
  const updateStudent = useUpdateStudent();
  const isPending = createStudent.isPending || updateStudent.isPending;

  const detailQuery = useGetStudent(student?.id ?? "", {
    query: {
      enabled: open && !!student?.id,
      queryKey: getGetStudentQueryKey(student?.id ?? ""),
    },
  });

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [gradeBand, setGradeBand] = useState<string>(CreateStudentBodyGradeBand["6-8"]);
  const [stateAssessment, setStateAssessment] = useState<string>(
    CreateStudentBodyStateAssessment.WIDA,
  );
  const [homeLanguage, setHomeLanguage] = useState("");

  const [listening, setListening] = useState("");
  const [speaking, setSpeaking] = useState("");
  const [reading, setReading] = useState("");
  const [writing, setWriting] = useState("");
  const [composite, setComposite] = useState("");
  const [initialLevels, setInitialLevels] = useState(EMPTY_LEVELS);

  useEffect(() => {
    if (!open) return;
    const source = detailQuery.data?.student ?? student;
    setName(source?.name ?? "");
    setEmail(source?.email ?? "");
    setPassword("");
    setConfirmPassword("");
    setGradeBand(source?.gradeBand ?? CreateStudentBodyGradeBand["6-8"]);
    setStateAssessment(source?.stateAssessment ?? CreateStudentBodyStateAssessment.WIDA);
    setHomeLanguage(source?.homeLanguage ?? "");
    setComposite("");

    if (!isEdit) {
      setListening("");
      setSpeaking("");
      setReading("");
      setWriting("");
      setInitialLevels(EMPTY_LEVELS);
      return;
    }

    const domains = detailQuery.data?.progress.domains ?? [];
    const levelFor = (domain: string) =>
      formatLevel(domains.find((d) => d.domain === domain)?.currentLevel);
    const nextLevels = {
      listening: levelFor("listening"),
      speaking: levelFor("speaking"),
      reading: levelFor("reading"),
      writing: levelFor("writing"),
    };
    setListening(nextLevels.listening);
    setSpeaking(nextLevels.speaking);
    setReading(nextLevels.reading);
    setWriting(nextLevels.writing);
    setInitialLevels(nextLevels);
  }, [open, student, detailQuery.data, isEdit]);

  const categoricalOptions = CATEGORICAL_OPTIONS[stateAssessment] ?? null;
  const detailLoading = isEdit && (detailQuery.isLoading || !detailQuery.data);

  const buildCreateScores = () => {
    if (categoricalOptions) {
      const scores: Record<string, string> = {};
      if (listening) scores.telpasListening = listening;
      if (speaking) scores.telpasSpeaking = speaking;
      if (reading) scores.telpasReading = reading;
      if (writing) scores.telpasWriting = writing;
      return Object.keys(scores).length > 0 ? scores : undefined;
    }
    const scores: Record<string, number> = {};
    if (listening) scores.listening = parseFloat(listening);
    if (speaking) scores.speaking = parseFloat(speaking);
    if (reading) scores.reading = parseFloat(reading);
    if (writing) scores.writing = parseFloat(writing);
    if (composite) scores.composite = parseFloat(composite);
    return Object.keys(scores).length > 0 ? scores : undefined;
  };

  const buildChangedLevels = () => {
    const scores: Record<string, number> = {};
    if (listening && !levelsMatch(listening, initialLevels.listening)) {
      scores.listening = parseFloat(listening);
    }
    if (speaking && !levelsMatch(speaking, initialLevels.speaking)) {
      scores.speaking = parseFloat(speaking);
    }
    if (reading && !levelsMatch(reading, initialLevels.reading)) {
      scores.reading = parseFloat(reading);
    }
    if (writing && !levelsMatch(writing, initialLevels.writing)) {
      scores.writing = parseFloat(writing);
    }
    return Object.keys(scores).length > 0 ? scores : undefined;
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast({ title: "Name required", description: "Please enter the student's name.", variant: "destructive" });
      return;
    }

    try {
      if (isEdit && student) {
        const trimmedEmail = email.trim();
        const nextPassword = password.trim();
        const previousEmail = (detailQuery.data?.student.email ?? student.email ?? "").trim();
        if (!trimmedEmail && previousEmail) {
          toast({ title: "Email required", description: "This student already has a login email.", variant: "destructive" });
          return;
        }
        if (nextPassword && nextPassword.length < 8) {
          toast({ title: "Password too short", description: "Password must be at least 8 characters.", variant: "destructive" });
          return;
        }
        if (nextPassword && nextPassword !== confirmPassword.trim()) {
          toast({ title: "Passwords do not match", description: "Enter the same new password twice.", variant: "destructive" });
          return;
        }
        if (nextPassword && !trimmedEmail) {
          toast({ title: "Email required", description: "Add an email before setting a password.", variant: "destructive" });
          return;
        }

        const invalidLevel = [
          [listening, initialLevels.listening],
          [speaking, initialLevels.speaking],
          [reading, initialLevels.reading],
          [writing, initialLevels.writing],
        ].some(([value, initial]) => value.trim() && !levelsMatch(value, initial) && Number.isNaN(parseFloat(value)));
        if (invalidLevel) {
          toast({ title: "Invalid level", description: "Enter a numeric current level for each domain you change.", variant: "destructive" });
          return;
        }

        const scores = buildChangedLevels();

        await updateStudent.mutateAsync({
          studentId: student.id,
          data: {
            name: trimmedName,
            gradeBand: gradeBand as CreateStudentBodyGradeBand,
            homeLanguage: homeLanguage.trim(),
            email: trimmedEmail || null,
            ...(nextPassword ? { password: nextPassword } : {}),
            ...(scores ? { scores } : {}),
          },
        });
        await queryClient.invalidateQueries({ queryKey: getGetStudentQueryKey(student.id) });
        toast({ title: "Profile updated", description: `${trimmedName}'s profile was saved.` });
      } else {
        if (!teacherId) {
          toast({ title: "Could not add student", description: "Missing teacher account.", variant: "destructive" });
          return;
        }
        const trimmedEmail = email.trim() || undefined;
        const initialScores = buildCreateScores();

        await createStudent.mutateAsync({
          data: {
            teacherId,
            name: trimmedName,
            email: trimmedEmail,
            gradeBand: gradeBand as CreateStudentBodyGradeBand,
            stateAssessment: stateAssessment as CreateStudentBodyStateAssessment,
            homeLanguage: homeLanguage.trim() || undefined,
            initialScores,
          },
        });
        const added = trimmedEmail
          ? `${trimmedName} is on your roster. An invite was sent to ${trimmedEmail}.`
          : `${trimmedName} is now on your roster.`;
        toast({ title: "Student added", description: added });
      }
      onSuccess?.();
      onOpenChange(false);
    } catch (err) {
      toast({
        title: "Something went wrong",
        description: extractErrorMessage(err, "We couldn't save this student. Please try again."),
        variant: "destructive",
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`rounded-2xl border-border max-h-[90vh] flex flex-col overflow-hidden ${
          isEdit ? "sm:max-w-xl" : "sm:max-w-md"
        }`}
      >
        <DialogHeader>
          <DialogTitle className="text-xl font-black text-foreground">
            {isEdit ? "Update profile" : "Add Student"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground font-medium">
            {isEdit
              ? "Edit this student's details, login, and current domain levels."
              : "Add a new student to your roster."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2 overflow-y-auto pr-1 flex-1 min-h-0">
          {detailLoading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin mr-2" />
              Loading student...
            </div>
          ) : (
            <>
              <section className="space-y-3">
                {isEdit && (
                  <p className="text-xs font-black uppercase tracking-wide text-muted-foreground">
                    Student details
                  </p>
                )}
                <div className={isEdit ? "grid grid-cols-1 sm:grid-cols-2 gap-3" : "space-y-4"}>
                  <InputField
                    label="Name"
                    id="student-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Full name"
                  />
                  <InputField
                    label={
                      isEdit
                        ? "Email"
                        : <>Email <span className="font-medium text-muted-foreground">(optional — sends invite)</span></>
                    }
                    id="student-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="student@school.edu"
                  />
                </div>

                <div className={isEdit ? "grid grid-cols-1 sm:grid-cols-2 gap-3" : "space-y-4"}>
                  <SelectField
                    label="Grade band"
                    value={gradeBand}
                    onChange={setGradeBand}
                    options={GRADE_BAND_OPTIONS}
                  />
                  {isEdit ? (
                    <div className="space-y-1.5">
                      <p className="text-sm font-semibold text-foreground">State assessment</p>
                      <p className="text-sm font-bold text-muted-foreground bg-muted px-3 py-2 rounded-lg h-12 flex items-center">
                        {stateAssessment}
                      </p>
                    </div>
                  ) : (
                    <SelectField
                      label="State assessment"
                      value={stateAssessment}
                      onChange={setStateAssessment}
                      options={ASSESSMENT_OPTIONS}
                    />
                  )}
                </div>

                <InputField
                  label={<>Home language <span className="font-medium text-muted-foreground">(optional)</span></>}
                  id="student-home-language"
                  value={homeLanguage}
                  onChange={(e) => setHomeLanguage(e.target.value)}
                  placeholder="e.g. Spanish"
                />
              </section>

              <section className="space-y-3 pt-1 border-t border-border">
                <p className="text-xs font-black uppercase tracking-wide text-muted-foreground pt-3">
                  {isEdit ? "Current levels" : "Initial scores"}
                </p>
                <p className="text-xs text-muted-foreground -mt-1">
                  {isEdit
                    ? "Each box shows the student's current level. Change any value and save."
                    : "Enter this student's most recent official score per domain to set their starting level. Leave blank to start at the assessment minimum."}
                </p>
                {categoricalOptions && !isEdit ? (
                  <div className="grid grid-cols-2 gap-3">
                    <SelectField
                      label="Listening"
                      value={listening}
                      onChange={setListening}
                      options={categoricalOptions.map((o) => ({ value: o, label: o }))}
                      placeholder="Select..."
                    />
                    <SelectField
                      label="Speaking"
                      value={speaking}
                      onChange={setSpeaking}
                      options={categoricalOptions.map((o) => ({ value: o, label: o }))}
                      placeholder="Select..."
                    />
                    <SelectField
                      label="Reading"
                      value={reading}
                      onChange={setReading}
                      options={categoricalOptions.map((o) => ({ value: o, label: o }))}
                      placeholder="Select..."
                    />
                    <SelectField
                      label="Writing"
                      value={writing}
                      onChange={setWriting}
                      options={categoricalOptions.map((o) => ({ value: o, label: o }))}
                      placeholder="Select..."
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <InputField id="student-listening" label="Listening" type="number" step="0.1" value={listening} onChange={(e) => setListening(e.target.value)} />
                    <InputField id="student-speaking" label="Speaking" type="number" step="0.1" value={speaking} onChange={(e) => setSpeaking(e.target.value)} />
                    <InputField id="student-reading" label="Reading" type="number" step="0.1" value={reading} onChange={(e) => setReading(e.target.value)} />
                    <InputField id="student-writing" label="Writing" type="number" step="0.1" value={writing} onChange={(e) => setWriting(e.target.value)} />
                    {!isEdit && stateAssessment === CreateStudentBodyStateAssessment.WIDA && (
                      <InputField label="Composite" type="number" step="0.1" value={composite} onChange={(e) => setComposite(e.target.value)} />
                    )}
                  </div>
                )}
              </section>

              {isEdit && (
                <section className="space-y-3 pt-1 border-t border-border">
                  <p className="text-xs font-black uppercase tracking-wide text-muted-foreground pt-3">
                    Login
                  </p>
                  <InputField
                    label={<>New password <span className="font-medium text-muted-foreground">(optional)</span></>}
                    id="student-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Leave blank to keep the current password"
                  />
                  {password.trim() && (
                    <InputField
                      label="Confirm password"
                      id="student-password-confirm"
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter the new password"
                    />
                  )}
                </section>
              )}
            </>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
            className="font-bold border-border rounded-lg"
          >
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={isPending || detailLoading}
            className="btn-brand font-bold rounded-lg"
          >
            {isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            {isEdit ? "Save profile" : "Add student"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
